/* Régie LED — sources d'image : chaque clip qui joue devient une texture WebGL mise à jour à chaque image.
 * Interface commune : { tex, w, h, ready, stretch, setClip(clip), start(t0), update(now, env), dispose() } */
import { meetIn, pastEnd, lagOf, shift, waitMore } from './calage.js';
import { hexToRgb, zoneQuad, shapeGroups, zonePoint, nextHour } from './model.js';
import { lightState, LFX_SPATIAL } from './lightfx.js';

class Base {
  constructor(eng, clip) { this.eng = eng; this.gl = eng.gl; this.clip = clip; this.tex = eng.newTex(); this.w = 0; this.h = 0; this.ready = false; this.t0 = Date.now(); this.level = 0; }
  setClip(clip) { this.clip = clip; }
  /** Événement pour l'enregistreur de diagnostic (seule la fenêtre de sortie définit eng.note). */
  note(what, detail) { this.eng.note?.(`« ${this.clip?.name || String(this.clip?.src || '').split('/').pop() || 'vidéo'} » ${what}${detail ? ' ' + detail : ''}`); }
  start(t0) { this.t0 = t0; }
  update() {}
  /** Reprend l'image d'une source remplacée (erreur, fichier changé) : elle reste au mur jusqu'à la première nouvelle. */
  adopt(old) { if (!old?.ready || !old.tex) return; [this.tex, old.tex] = [old.tex, this.tex]; this.w = old.w; this.h = old.h; this.stretch ||= old.stretch; this.premul = old.premul; this.ready = this.stale = true; }
  /** La vraie image est là. */
  arrived() { this.badFor = 0; this.stale = this.error = this.failed = false; if (this.eng.reprise?.size) this.eng.reprise.plays(this.key ?? this.clip.id, Date.now()); }
  /** `flipped` : image déjà retournée (ImageBitmap créée avec imageOrientation 'flipY') ; WebGL ignore UNPACK_FLIP_Y pour
   *  une ImageBitmap, il faut donc la retourner à sa création, sinon l'image s'affiche la tête en bas. */
  upload(el, flipped = false) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !flipped);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el); } catch { /* image pas encore décodable */ }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  }
  /** Image d'une vidéo vers la carte graphique. Dans les aperçus de la régie, une vidéo bien plus grande que l'aperçu (4K…) est
   *  d'abord réduite : une 4K complète à chaque image, dans deux ou trois aperçus en plus de la sortie, peut saturer un PC portable
   *  (vidéo figée à la sortie). La fenêtre de sortie, elle, garde toujours la pleine résolution. */
  uploadVideo(v) {
    const eng = this.eng;
    if (eng.role === 'output' || !eng.maxW || v.videoWidth <= eng.maxW * 2) return this.upload(v);
    const w = Math.round(eng.maxW * 1.5), h = Math.max(1, Math.round(v.videoHeight * w / v.videoWidth));
    const cv = this.small ||= document.createElement('canvas');
    if (cv.width !== w || cv.height !== h || !this.smallCtx) { cv.width = w; cv.height = h; this.smallCtx = cv.getContext('2d', { alpha: false }); }
    try { this.smallCtx.drawImage(v, 0, 0, w, h); } catch { return; }
    this.upload(cv);
  }
  /** Suit les images que le décodeur produit vraiment (requestVideoFrameCallback). Sans ça, une vidéo à 30 i/s était renvoyée
   *  à la carte graphique à chaque rafraîchissement de l'écran : 144 fois par seconde sur un écran 144 Hz, soit près de 5 fois trop
   *  pour une 4K (saccades sous Windows, où cet envoi coûte cher). */
  watchFrames(v) {
    if (typeof v.requestVideoFrameCallback !== 'function') return;
    this.rvfc = true;
    let last = null;
    const cb = (_now, m) => {
      this.fresh = true;
      // Durée d'une image de cette vidéo (ms), d'après les images présentées : la valeur du milieu des 12 dernières.
      // Pas la plus courte : un seul comptage irrégulier du navigateur doublait les envois (Mac, 30 vidéos : 105 dessins/s au lieu de 120).
      const n = m && last ? m.presentedFrames - last.presentedFrames : 0, d = n > 0 ? (m.mediaTime - last.mediaTime) * 1000 / n / (v.playbackRate || 1) : 0;
      if (d > 4 && d < 100) { const L = this.paces ||= []; L.push(d); if (L.length > 12) L.shift(); const o = [...L].sort((x, y) => x - y); this.pace = o[L.length >> 1]; const F = this.films ||= []; F.push(d * (v.playbackRate || 1) / (this.rate || 1)); if (F.length > 12) F.shift(); if (F.length > 7) this.native = Math.min(this.native || Infinity, [...F].sort((x, y) => x - y)[2]); }      // native : rythme du fichier, même quand la moitié des images se perd
      last = m; if (!this.gone) v.requestVideoFrameCallback(cb);
    };
    v.requestVideoFrameCallback(cb);
  }
  /** Faut-il renvoyer l'image ? Oui si le navigateur annonce une nouvelle image, ou si la durée d'une image est passée depuis le dernier envoi :
   *  l'annonce arrive parfois juste après notre dessin, et l'image suivante la remplaçait avant d'avoir été montrée (jusqu'à 14 images perdues
   *  sur 60 sous Windows, vidéo pourtant entièrement décodée). Par sécurité aussi toutes les 0,5 s (navigateur sans requestVideoFrameCallback). */
  freshFrame() {
    const now = performance.now(), since = now - (this.upAt || 0);
    if (!this.rvfc || this.fresh || !this.ready || since > 500 || (this.tight() && !this.v?.paused && since > this.pace * 0.9 && !(this.eng.cadence?.slow && this.decoded() === this.upCount))) { this.fresh = false; this.upAt = now; this.upCount = this.decoded(); return true; }
    return false;
  }
  /** Images sorties du décodeur. Rien de nouveau depuis le dernier envoi : inutile de renvoyer la même. Sur une puce saturée ces renvois l'étouffaient un peu
   *  plus (HP, 26/12, trois sorties en 4K : 9 envois par seconde pour 5 images décodées). Seulement en cadence allégée : ce compteur est parfois en retard sur l'image, et
   *  l'économie faisait perdre 5 à 13 % des images au Lenovo (six vidéos à 60 superposées, 26/12). */
  decoded() { return this.v?.getVideoPlaybackQuality?.().totalVideoFrames ?? NaN; }
  /** L'écran va à peine aussi vite que la vidéo (60 i/s sur 60 Hz) : une annonce en retard fait perdre une image. Sur un écran à 120 Hz elle est
   *  prise au dessin suivant ; forcer l'envoi n'y ferait que charger la carte (Mac, 30 vidéos : 94 % des images au lieu de 100). */
  tight() { return this.pace > 0 && this.eng.role === 'output' && this.eng.fps > 0 && this.pace * this.eng.fps < 1500; }
  dispose() { this.gone = true; this.gl.deleteTexture(this.tex); }
}

/** Son d'un élément <video> : seulement dans la fenêtre de sortie (l'aperçu de la régie reste muet), au volume du clip,
 *  vers le périphérique de sortie choisi dans les Réglages (eng.sinkId ; '' = sortie du Mac). */
function applyAudio(src, v) {
  // src.level : volume du clip × fondu de son calque (engine.js), le plus fort si plusieurs zones partagent la même lecture.
  const eng = src.eng, vol = eng.role === 'output' && !eng.silent && !eng.live?.mute ? Math.min(1, Math.max(0, +src.level || 0)) : 0;
  if (vol > 0 && !src.blocked) { if (v.muted) v.muted = false; if (Math.abs(v.volume - vol) > 0.005) v.volume = vol; }
  else if (!v.muted) v.muted = true;
  // Sortie son choisie absente (télé débranchée ou éteinte, carte son retirée) : sortie par défaut, jusqu'à son retour (eng.sinkOk,
  // tenu par la fenêtre de sortie). Avant, un échec faisait réessayer à chaque image : erreurs en boucle et son coupé.
  const sink = eng.role === 'output' && eng.sinkOk !== false ? (eng.sinkId || '') : '';
  if (v.setSinkId && src.sink !== sink) {
    src.sink = sink;
    v.setSinkId(sink).catch(() => { eng.sinkError = true; if (sink) { eng.sinkOk = false; v.setSinkId('').catch(() => {}); } });
  }
}

/** Secondes de vidéo déjà chargées devant la position de lecture. */
export function bufferedAhead(v) {
  const t = v.currentTime, b = v.buffered;
  for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.05 && b.end(i) >= t) return (b.end(i) - t).toFixed(1);
  return '0';
}
/** Image figée : délai avant de relancer la vidéo (ms), selon que ses données sont déjà chargées ou non. */
export const STUCK_QUICK = 700, STUCK_SLOW = 2500;
class VideoSource extends Base {
  constructor(eng, clip) {
    super(eng, clip);
    const v = this.v = document.createElement('video');
    // Copie allégée (même vidéo à la taille du mur, en H.264) si le serveur en a fait une : choisie à la création de la source
    // seulement, jamais en pleine lecture. L'original reste la référence (clip.src).
    const m = /^\/media-opt\/([^/?#]+)$/.exec(String(eng.videoUrl?.(clip.src) || ''));
    const lite = m ? '/media-opt/' + m[1] : null;                    // seulement une copie du serveur local
    v.playsInline = true; v.preload = 'auto'; v.muted = true;
    // Aperçu de la régie servi par l'image du mur (mirror.js) : le fichier n'est pas ouvert du tout, sinon chaque lancement crée un second
    // décodeur dans la carte graphique, pour une image qui ne se verra pas. Ouvert dès que l'aperçu en a besoin (wake).
    this.dormant = !!eng.asleep && eng.role !== 'output' && clip.end !== 'next';
    const open = () => { if (lite) { v.src = lite; this.note('lue en copie allégée', decodeURIComponent(m[1])); } else v.src = clip.src; };
    // Changements répétés : elle attend que la carte graphique ait rendu la mémoire des vidéos fermées juste avant (ouvertures.js).
    this.waiting = false; this.opened = false; this.col = eng.columning || null; this.solo = !this.col; this.askedAt = Date.now();
    this.tryOpen = () => { this.waiting = !!eng.gated && !eng.gate.may(Date.now(), this.solo, this.col); if (!this.waiting) { const late = Date.now() - this.askedAt; if (eng.gated && !this.dormant && late > 500) this.note('ouverture retardée', `${(late / 1000).toFixed(1)} s, carte graphique très chargée`); this.opened = true; eng.gate.opened(Date.now(), this.solo, this.col); open(); } return this.opened; };
    this.wake = () => { this.dormant = false; this.askedAt = Date.now(); if (this.tryOpen()) this.start(this.t0); };
    if (!this.dormant) this.tryOpen();
    v.addEventListener('ended', () => {
      if (this.clip.end === 'next') { if (!this.endedSent) { this.endedSent = true; eng.finished(this.clip.id, this.t0); } }
      else if (this.loops()) { v.currentTime = this.seg().a; this.play(); }        // boucle avec un point de début : on repart de là
    });
    v.addEventListener('loadedmetadata', () => { (eng.tailles ||= new Map()).set(this.clip?.src, Math.max(1, v.videoWidth * v.videoHeight / 2073600)); eng.gate.sized(Date.now(), v.videoWidth * v.videoHeight); if (this.lateSeek) this.seekLate(); });
    v.addEventListener('error', () => { if (this.gone) return; this.error = this.failed = true; this.errorCode = v.error?.code || 0; this.note('erreur de lecture', v.error?.message || v.error?.code || ''); });
    // Enregistreur de diagnostic (fenêtre de sortie seulement) : attentes de données, reprises, bouclages.
    // Avec la réserve déjà chargée devant la lecture : ~0 s = les données n'arrivent pas assez vite (disque, OneDrive, serveur) ;
    // plusieurs secondes = le décodeur ou la carte graphique ne suit pas. C'est ce qui distingue les deux pannes.
    v.addEventListener('waiting', () => this.note('attend des données', `à ${v.currentTime.toFixed(2)} s, réserve ${bufferedAhead(v)} s`));
    v.addEventListener('stalled', () => this.note('téléchargement bloqué', `à ${v.currentTime.toFixed(2)} s`));
    v.addEventListener('seeking', () => { if (this.wasNearEnd) this.note('bouclage', `retour à ${v.currentTime.toFixed(2)} s`); });
    v.addEventListener('timeupdate', () => { const d = v.duration; this.wasNearEnd = isFinite(d) && d > 0 && v.currentTime > d - 0.6; });
    v.addEventListener('ended', () => this.note('fin de la vidéo', ''));
    this.kicks = 0; this.stuckAt = 0;
    this.watchFrames(v);
    this.setClip(clip);
  }
  adopt(old) { super.adopt(old); this.stretch = false; }
  loops() { const c = this.clip; return c.end !== 'hold' && c.end !== 'next'; }
  /** Portion lue : de `start` à `stop` (secondes ; 0 = début / fin de la vidéo). */
  seg() {
    const c = this.clip, d = this.v.duration; let a = Math.max(0, +c.start || 0);
    if (isFinite(d) && d > 0 && a >= d - 0.1) a = 0;           // point de début après la fin (fichier remplacé par un plus court) : lu depuis le début
    let b = +c.stop > a ? +c.stop : Infinity;
    if (isFinite(d) && d > 0) b = Math.min(b, d);
    return { a, b, cut: a > 0 || +c.stop > a };
  }
  setClip(clip) {
    this.clip = clip;
    const v = this.v;
    const loop = this.loops() && !this.seg().cut;          // avec une découpe, la boucle est gérée à la main (le navigateur repartirait de 0)
    if (v.loop !== loop) v.loop = loop;
    const rate = Math.min(4, Math.max(0.1, +clip.speed || 1));
    if (this.rate !== rate) { this.rate = rate; this.paces = []; this.films = []; this.native = 0; }      // le rythme attendu change avec la vitesse
    const r = Math.min(4, rate * (this.glisse || 1)); if (v.playbackRate !== r) v.playbackRate = r;      // glisse : cette sortie rejoint la principale (calage.js)
  }
  sound() { applyAudio(this, this.v); }
  /** exact : relance sur place d'une vidéo déjà à l'écran (reprise, saut de position) : elle repart exactement d'où il faut, sans rendez-vous, sinon jusqu'à 2 s de son et d'image sautaient. */
  seekLate(exact = false) {
    const v = this.v, { a, b } = this.seg();
    if (!isFinite(b)) return;
    // Rendez-vous : elle charge l'image d'un peu plus tard, et part quand cette heure arrive. Placée à l'heure exacte, elle gardait comme retard tout son temps
    // de chargement (une à deux secondes pour une 4K sur le HP) : deux sorties côte à côte étaient décalées. Seulement s'il y a plusieurs sorties.
    const len = Math.max(0.1, b - a), now = performance.now(), lag = this.pausedAt ? 0 : this.eng.lagHere?.(this) || 0, late = ((this.pausedAt || Date.now()) - this.t0) / 1000 * this.rate - lag;
    let hold = exact || this.pausedAt || !this.eng.together?.() ? 0 : meetIn(this.eng.loadMs, this.eng.gated, !!this.eng.cadence?.slow); if (!this.loops() && late + hold / 1000 * this.rate > len - 0.5) hold = 0;
    if (hold && this.loops()) hold += pastEnd(Math.max(0, late + hold / 1000 * this.rate), len, (this.eng.gated && this.eng.cadence?.slow ? 1 : 0.4) * this.rate) / this.rate * 1000;
    const el = Math.max(0, late + hold / 1000 * this.rate); this.meetAt = hold ? now + hold : 0; this.askedLate = hold ? now : 0; this.lagUsed = lag; this.more = 0; if (hold && !v.paused) v.pause();
    v.currentTime = this.loops() ? a + (!this.pausedAt && len - el % len < 0.05 ? 0 : el % len) : Math.min(a + el, Math.max(a, b - 0.05));
    this.lateSeek = false;
  }
  /** Position dans `s` secondes de film, boucle comprise. */
  after(s) {
    const { a, b } = this.seg(), x = this.v.currentTime + s; if (x < a) return this.loops() && isFinite(b) ? x + Math.max(0.1, b - a) : a; if (!isFinite(b) || x < b - 0.05) return x;
    return this.loops() ? a + (x - a) % Math.max(0.1, b - a) : Math.max(this.v.currentTime, b - 0.05);
  }
  /** Écran Préparation (eng.staging) : une vidéo « en attente » (clip.hold) reste figée sur son point de départ tant qu'elle
   *  n'est pas à la sortie ; dès qu'elle y passe, elle joue en même temps que le mur. */
  frozen() { const e = this.eng; return !!(e.staging && this.clip.hold !== false && !(e.isLive && e.isLive(this.clip.id))); }
  /** Simple reprise après une pause : elle repart de l'image où elle s'est arrêtée, sans déplacement. La replacer à l'heure exacte lui faisait sauter le petit
   *  retard qu'elle avait déjà en jouant, et ce déplacement la figeait environ trois secondes sur une puce chargée (HP, 26/12). Faux si la position a été changée. */
  resumes() {
    const p = this.pauseRef, v = this.v, { a, b } = this.seg(), len = this.loops() && isFinite(b) ? Math.max(0.1, b - a) : Infinity;
    if (!p || this.pausedAt || !this.pausedByUs || v.seeking || v.readyState < 2) return false;
    const moved = (Date.now() - this.t0) - (p.at - p.t0), lag = shift(lagOf({ t0: p.t0, at: v.currentTime, a, rate: this.rate }, p.at), 0, len);
    return moved > -60 && moved < 400 && Math.abs(lag) < 1.5;      // moved : le temps que l'ordre arrive jusqu'ici ; au-delà, c'est un saut demandé
  }
  start(t0) {
    const exact = !!this.shown && !this.idle && t0 !== this.t0; this.glisse = 1; this.meetAt = this.askedLate = 0; this.t0 = t0; this.idle = false; this.held = false; this.endedSent = false; this.stuckAt = 0; this.kicks = 0; this.ran = 0;
    if (this.dormant || this.waiting) return;                                // calée sur t0 à son ouverture
    const v = this.v;
    if (this.frozen()) { this.wasFrozen = true; v.pause(); try { v.currentTime = this.seg().a; } catch { /* pas encore chargée */ } return; }
    if (exact && this.resumes()) return this.play();
    if (Date.now() - t0 > 400) { this.lateSeek = true; if (v.readyState >= 1) this.seekLate(exact); }   // fenêtre ouverte en cours de route, ou saut de position
    else { try { v.currentTime = this.seg().a; } catch { /* pas encore chargée */ } }
    this.play();
  }
  play() {
    if (this.meetAt > performance.now()) return;                          // rendez-vous : voir seekLate
    if (this.failed) return;                                              // rouverte par reprise.js ; un refus ici passerait pour un son bloqué
    const v = this.v, p = v.play();
    if (p) p.catch(e => {
      if (e?.name === 'AbortError') return;                                  // arrêtée par nous juste après son départ (cachée, pause) : pas un refus du navigateur, le son reste
      if (e?.name !== 'NotAllowedError') return;                             // fichier ou décodeur en erreur : rien à voir avec le son
      if (!v.muted) { this.blocked = true; v.muted = true; this.eng.audioBlocked = true; v.play().catch(() => {}); }
    });
  }
  /** Plus aucun calque ne l'affiche : elle s'arrête tout de suite au lieu d'être décodée jusqu'à sa libération (1,5 s après). À
   *  chaque changement de scène, l'ancienne et la nouvelle étaient lues ensemble, au moment où l'ordinateur a le plus à faire. */
  rest() { if (this.idle) return; this.idle = true; this.v.pause(); }
  update() {
    const v = this.v;
    if (this.dormant) { if (this.eng.asleep && this.clip.end !== 'next') { this.idle = false; return; } this.wake(); }
    if (this.waiting) { if (!this.tryOpen()) return; this.start(this.t0); }
    if (this.failed) return;                                                // en erreur : sa dernière image reste, sans renvoyer du noir
    if (this.idle) this.start(this.t0);                                     // de nouveau affichée avant d'être libérée : elle repart au bon endroit
    // Aperçus de la régie sur un PC trop juste (eng.stillVideos) : la vidéo s'arrête sur son image, elle n'est plus décodée ni
    // téléchargée en double — seule la sortie la joue. HP à puce Intel : chaque vidéo était lue 2 à 3 fois (sortie + aperçus),
    // et les vidéos de la sortie attendaient leurs données en boucle. Au retour à la normale, elle repart calée sur le mur.
    // Jamais une vidéo qui enchaîne la suite à sa fin (clip.end = 'next') : c'est sa fin, dans la régie, qui déclenche la suite.
    // Sortie : même arrêt pour une vidéo entièrement cachée par d'autres (eng.hiddenVideos) ; elle repart calée dès qu'elle se découvre.
    if (this.eng.role === 'output' ? this.covered : this.eng.stillVideos && this.clip.end !== 'next') {
      // Tout de suite, sans attendre la première image (une vidéo en pause la charge quand même) : lire une 4K pendant la seconde de
      // son lancement, en plus de la sortie, suffisait à mettre le mur en retard pour une vingtaine de secondes.
      if (!this.stilled && this.covered) this.note('cachée par d\'autres vidéos : plus décodée', '');
      if (!v.paused || this.covered) { this.stilled = true; v.pause(); }
      if (this.ready) return;
    } else if (this.stilled) { this.stilled = false; this.start(this.t0); }      // recalée sur le mur
    if (this.frozen()) {                                                     // figée sur le point de départ (image seule)
      this.wasFrozen = true;
      const a = this.seg().a;
      if (!v.paused) v.pause();
      if (v.readyState >= 1 && Math.abs(v.currentTime - a) > 0.25 && !v.seeking) v.currentTime = a;
    } else if (this.wasFrozen) { this.wasFrozen = false; this.start(this.t0); }   // elle vient de passer à la sortie : lecture calée sur le mur
    if (this.askedLate && v.readyState >= 3 && !v.seeking) { this.eng.loadMs = Math.min(1600, Math.max(performance.now() - this.askedLate, (this.eng.loadMs || 0) * 0.7)); this.askedLate = 0; }
    if (this.meetAt && this.pausedAt) { this.meetAt = this.askedLate = 0; this.seekLate(); }      // mise en pause avant son départ : l'image de la pause, la même partout
    if (this.meetAt && performance.now() >= this.meetAt) {                    // la principale a calé depuis la mise en place : partir maintenant, ce serait partir en avance
      const { a, b } = this.seg(), plus = this.pausedAt ? 0 : waitMore(this.lagUsed || 0, this.eng.lagHere?.(this, true) ?? NaN, this.loops() && isFinite(b) ? Math.max(0.1, b - a) : Infinity, this.more);
      if (plus) { this.lagUsed = (this.lagUsed || 0) + plus; this.more += plus; this.meetAt = performance.now() + plus / this.rate * 1000; this.note('attend la sortie principale', `${plus.toFixed(2)} s de plus`); }
    }
    if (this.meetAt && performance.now() >= this.meetAt) { this.meetAt = 0; if (!this.pausedAt && !this.frozen()) this.play(); }
    // Pause demandée par la régie : la vidéo s'arrête ; à la reprise, t0 a été décalé et start() la recale au bon endroit.
    if (this.pausedAt) { this.pauseRef = { at: this.pausedAt, t0: this.t0 }; if (!v.paused) { v.pause(); this.pausedByUs = true; } }
    else if (this.pausedByUs) { this.pausedByUs = false; this.play(); }
    // Le fichier se lit mais aucune image n'en sort (H.265 avec du son, sur un PC sans décodeur H.265) : même chose qu'une erreur, à signaler.
    if (v.readyState >= 2 && !v.videoWidth) { this.blindAt ||= Date.now(); if (!this.noPicture && Date.now() - this.blindAt > 800) { this.noPicture = this.error = true; this.note('aucune image : format vidéo non lu par cet ordinateur'); } } else if (v.videoWidth) this.blindAt = 0;
    if (this.eng.role === 'output' && this.wedged(v)) return;
    // Rouverte pour un nouveau lancement (launch, engine.js) : son ancienne position ne doit pas réapparaître, on attend l'image demandée.
    if (this.renew) { if (!this.renewing) { this.renewing = true; this.ready = false; } if (v.seeking || v.readyState < 2) return; this.renew = this.renewing = false; }
    if (v.readyState >= 2 && v.videoWidth) {
      this.shown = true; if (this.stale) { this.stale = false; this.ready = false; }                 // image reprise d'une vidéo en erreur : remplacée par la vraie
      if (this.eng.reprise.size) this.eng.reprise.plays(this.key ?? this.clip.id, Date.now());
      if (this.rvfc ? this.freshFrame() : (!this.ready || v.currentTime !== this.lastT)) { this.uploadVideo(v); this.lastT = v.currentTime; }
      this.w = v.videoWidth; this.h = v.videoHeight; this.ready = true;
      if (this.frozen()) return;
      const { a, b, cut } = this.seg();
      if (cut && isFinite(b) && v.currentTime >= b - 0.03) {                    // point de fin atteint
        if (this.loops()) v.currentTime = a;
        else if (!v.paused) { v.pause(); this.held = true; if (this.clip.end === 'next' && !this.endedSent) { this.endedSent = true; this.eng.finished(this.clip.id, this.t0); } }
      }
      if (this.eng.role === 'output') this.watchdog(v);
    }
  }
  /** Fenêtre de sortie : une vidéo qui doit jouer mais reste en pause, ou dont l'image ne bouge plus (décodeur bloqué, PC
   *  saturé), est relancée — plusieurs fois s'il le faut, et c'est noté dans le journal (Aide → Ouvrir le dossier des journaux). */
  watchdog(v) {
    const now = performance.now();
    if (this.stilled || this.held || this.pausedAt || v.ended || this.frozen()) { this.stuckAt = 0; return; }
    if (this.meetAt) { this.stuckAt = 0; return; }
    if (v.paused) {                                                       // lecture refusée ou interrompue : on relance (au plus toutes les 1,5 s)
      if (now - (this.kickAt || 0) > 1500) { this.kickAt = now; if (this.kicks++ >= 1) console.warn(`Vidéo « ${this.clip.name || this.clip.src} » en pause à la sortie : relance`); this.note('en pause : relancée', ''); this.play(); }
      return;
    }
    this.kicks = 0;
    if (v.seeking || v.currentTime !== this.wT) { if (!v.seeking) this.ran = (this.ran || 0) + 1; this.wT = v.currentTime; this.stuckAt = this.movedAt = now; return; }
    if (!this.stuckAt) { this.stuckAt = now; return; }
    // Décodeur bloqué, données pourtant chargées (HP, 25/12 : une vidéo sur trois ou quatre à 60 images/s) : rien ne sert d'attendre, seule la relance la
    // débloque. Sans données d'avance, c'est le disque ou le réseau : on lui laisse 2,5 s.
    // Seulement sous Windows avec décodage par la carte (eng.quickNudge), et sur une vidéo déjà partie : un démarrage chargé n'est pas un décodeur bloqué.
    const loaded = +bufferedAhead(v), ahead = loaded >= 1 || v.currentTime + loaded >= v.duration - 0.1, quick = !!this.eng.quickNudge && this.ran > 2 && v.readyState === 2 && ahead, wait = quick ? STUCK_QUICK : STUCK_SLOW;
    if (now - this.stuckAt > wait && now - (this.nudgeAt || -Infinity) > 4000) {
      this.nudgeAt = now; this.stuckAt = now;
      if (quick) this.eng.onNudge?.();
      console.warn(`Vidéo « ${this.clip.name || this.clip.src} » figée à la sortie (${v.videoWidth}×${v.videoHeight}, état ${v.readyState}) : relance`);
      this.note(quick ? 'figée, données chargées : décoincée' : 'figée 2,5 s : décoincée', `(${v.videoWidth}×${v.videoHeight}, état ${v.readyState})`);
      // Elle rattrape seulement le temps de l'arrêt, sinon elle garderait ce retard sur les autres sorties. Jamais recalée sur l'heure de lancement : après
      // un changement de vitesse ou des heures de boucle, elle sauterait ailleurs dans le film.
      try { v.currentTime = this.ran > 2 && ahead ? this.after((now - (this.movedAt || now)) / 1000 * v.playbackRate) : v.currentTime + 0.04; } catch { /* sans gravité */ }
      this.movedAt = now;
      this.play();
    }
  }
  /** Coincée en plein déplacement, ou sans image à montrer, alors que ses données sont là : watchdog() ne la voyait pas (il ne regarde que les vidéos qui
   *  ont une image) et elle restait figée sans fin. Redemandée après 4 s, puis rouverte. Sans données d'avance : disque ou réseau, on attend. */
  wedged(v) {
    const now = performance.now(), stuck = (v.seeking || v.readyState < 2) && this.shown && !v.paused && !v.ended && !v.error && !this.stilled && !this.held && !this.pausedAt && !this.frozen() && +bufferedAhead(v) >= 0.5;
    if (!stuck || v.currentTime !== this.jamT) { this.jamT = v.currentTime; this.jamAt = now; if (!stuck) this.jamN = 0; return false; }
    if (now - this.jamAt < 4000) return false;
    this.jamAt = now; this.jamN = (this.jamN || 0) + 1; this.eng.onNudge?.();
    this.note(this.jamN > 1 ? 'coincée malgré la relance : rouverte' : 'coincée en déplacement : redemandée', `(à ${v.currentTime.toFixed(2)} s, état ${v.readyState})`);
    if (this.jamN > 1) { this.failed = this.error = true; return true; }
    try { v.currentTime = this.after(0.04); } catch { /* sans gravité */ }
    this.play(); return false;
  }
  /** Position de lecture 0..1 dans la portion lue (pour la barre de progression de la régie). */
  progress() {
    let { a, b } = this.seg(); if (this.dormant) b = Math.min(b, this.eng.asleep?.[this.clip.src] || Infinity);
    if (!(isFinite(b) && b > a)) return 0;
    if (this.stilled || this.dormant) { const len = b - a, el = ((this.pausedAt || Date.now()) - this.t0) / 1000 * this.rate; return this.loops() ? (el % len) / len : Math.min(1, el / len); }   // figée dans l'aperçu : d'après le temps écoulé
    return Math.min(1, Math.max(0, (this.v.currentTime - a) / (b - a)));
  }
  /** Fichier sans piste son : certain seulement après deux secondes vraiment lues, son ouvert, sans un octet de son (retenu pour ce fichier, oublié s'il en vient). */
  silentFile() {
    const v = this.v, known = this.eng.silentFiles ||= new Set(), key = this.clip.src;
    if (v.webkitAudioDecodedByteCount !== 0) { known.delete(key); return false; }
    if (known.has(key)) return true;
    const t = v.currentTime, d = t - (this.heardT ?? t); this.heardT = t;             // temps de vidéo réellement lu : une attente de données ne compte pas
    if (v.muted || v.paused || v.seeking || v.readyState < 3 || d < 0 || d > 1) { this.heard = 0; return false; }
    if ((this.heard = (this.heard || 0) + d) > 2) known.add(key);
    return known.has(key);
  }
  /** Rend le décodeur et sa mémoire tout de suite. */
  release() { const v = this.v; if (!this.opened) return; this.opened = false; this.eng.gate.closed(Date.now(), v.videoWidth * v.videoHeight); v.pause(); v.removeAttribute('src'); v.load(); }
  dispose() { this.release(); super.dispose(); }
}

class ImageSource extends Base {
  constructor(eng, clip) {
    super(eng, clip);
    const img = this.img = new Image();
    img.onload = async () => {
      const w = img.naturalWidth || 1, h = img.naturalHeight || 1;       // donnés à la source avec l'image seulement : l'ancienne, encore au mur, se déformait
      // Très grande image (photo 8000×4000) : réduite avant d'aller à la carte graphique, sans bloquer l'affichage. Telle quelle,
      // chaque fenêtre en gardait 128 Mo et la sortie d'un PC à puce Intel tombait à 1 image/s. Sortie : 4096 px au plus ;
      // aperçus de la régie : deux fois leur largeur.
      const max = this.eng.role === 'output' || !this.eng.maxW ? 4096 : this.eng.maxW * 2, k = Math.min(1, max / Math.max(w, h));
      let src = img;
      if (k < 1 && typeof createImageBitmap === 'function') {
        try { src = await createImageBitmap(img, { resizeWidth: Math.round(w * k), resizeHeight: Math.round(h * k), resizeQuality: 'high', imageOrientation: 'flipY', premultiplyAlpha: 'none' }); } catch { src = img; }
        this.note?.('très grande image réduite', `${w}×${h} → ${Math.round(w * k)}×${Math.round(h * k)}`);
      }
      if (this.gone) { if (src !== img) src.close?.(); return; }
      this.w = w; this.h = h; this.stretch = this.premul = false; this.upload(src, src !== img); if (src !== img) src.close?.();
      this.arrived(); this.ready = true;
    };
    img.onerror = () => { if (!this.gone) this.error = this.failed = true; };      // rouverte par reprise.js : le fichier peut revenir (clé rebranchée, copie en cours)
    img.src = clip.src;
  }
}

/** Adresse de l'image d'une page de document (page à partir de 0). */
export const docPageUrl = (doc, page) => '/doc/' + encodeURIComponent(String(doc).toWellFormed()) + '/' + String(page + 1).padStart(3, '0') + '.jpg';

/** Document à pages (PDF, Word, Excel…) : affiche la page `clip.page` ; on garde la page précédente tant que la nouvelle charge. */
class DocSource extends Base {
  constructor(eng, clip) { super(eng, clip); this.cur = -1; this.loading = -1; }
  asked() { const c = this.clip; return Math.min(Math.max(1, +c.pages || 1) - 1, Math.max(0, Math.round(+c.page || 0))); }
  update() {
    const c = this.clip, n = Math.max(1, +c.pages || 1), page = this.asked();
    if (page === this.cur) { this.loading = -1; return; }                  // revenu avant la fin du chargement : la page demandée entre-temps ne s'affichera pas
    if (page === this.loading) return;
    this.loading = page;
    const img = new Image();
    img.onload = () => {
      if (this.loading !== page || this.dead || this.asked() !== page) return;      // arrivée trop tard : une autre page est demandée depuis
      this.w = img.naturalWidth || 1; this.h = img.naturalHeight || 1; this.stretch = this.premul = false; this.upload(img); this.arrived();
      this.cur = page; this.loading = -1; this.ready = true;
      if (page + 1 < n) new Image().src = docPageUrl(c.doc, page + 1);        // la page suivante est prête d'avance
    };
    img.onerror = () => { if (this.loading === page) { this.loading = -1; this.cur = page; this.error = this.failed = true; } };
    img.src = docPageUrl(c.doc, page);
  }
  dispose() { this.dead = true; super.dispose(); }
}

class CameraSource extends Base {
  constructor(eng, clip) {
    super(eng, clip);
    const v = this.v = document.createElement('video');
    v.playsInline = true; v.muted = true; this.watchFrames(v);
    const video = { width: { ideal: 1920 }, height: { ideal: 1080 } };
    if (clip.deviceId) video.deviceId = { exact: clip.deviceId };
    // Le son de la source (entrée audio de la carte de capture) n'est demandé que par la fenêtre de sortie, telle quelle (sans traitement « voix »).
    const wantAudio = eng.role === 'output' && !eng.silent && clip.audio;
    const audio = wantAudio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false, ...(clip.audioDeviceId ? { deviceId: { exact: clip.audioDeviceId } } : {}) } : false;
    const md = navigator.mediaDevices;
    (md ? md.getUserMedia({ video, audio }).catch(e => (wantAudio ? md.getUserMedia({ video, audio: false }).then(s => { eng.cameraError = 'Son de la source indisponible : ' + (e.message || e); return s; }) : Promise.reject(e))) : Promise.reject(new Error('indisponible')))
      .then(stream => {
        if (this.dead) return stream.getTracks().forEach(t => t.stop());
        this.stream = stream; v.srcObject = stream; this.play();
        for (const t of stream.getVideoTracks()) t.addEventListener('ended', () => { if (!this.dead) { this.error = this.failed = true; this.note('débranchée ou coupée'); } });
      })
      .catch(e => { if (this.dead) return; this.error = this.failed = true; eng.cameraError = String(e.message || e); eng.cameraLost = true; });
  }
  sound() { applyAudio(this, this.v); }
  play() {
    const p = this.v.play();
    if (p) p.catch(() => { if (!this.v.muted) { this.blocked = true; this.v.muted = true; this.eng.audioBlocked = true; this.v.play().catch(() => {}); } });
  }
  update() {
    const v = this.v; if (this.failed) return;
    if (v.readyState >= 2 && v.videoWidth) { if (this.stale) { this.stretch = this.premul = false; this.ready = false; }
      if (this.eng.cameraLost && !this.ready) { this.eng.cameraLost = false; this.eng.cameraError = ''; }      // revenue ; « son indisponible » reste affiché
      this.arrived(); if (this.freshFrame()) this.upload(v); this.w = v.videoWidth; this.h = v.videoHeight; this.ready = true; }
  }
  dispose() { this.dead = true; this.stream?.getTracks().forEach(t => t.stop()); this.v.srcObject = null; super.dispose(); }
}

const pad = n => String(n).padStart(2, '0');

class TextSource extends Base {
  constructor(eng, clip) {
    super(eng, clip);
    this.cv = document.createElement('canvas');
    this.ctx = this.cv.getContext('2d');
    this.stretch = true;
    this.sig = '';
  }
  content(now) {
    const c = this.clip;
    if (c.mode === 'clock') {
      const d = new Date(now);
      return pad(d.getHours()) + ':' + pad(d.getMinutes()) + (c.secs ? ':' + pad(d.getSeconds()) : '');
    }
    if (c.mode === 'countdown') {
      let target;
      if (c.cdMode === 'heure') {
        target = nextHour(now, c.cdTime);
      } else target = this.t0 + (+c.cdMin || 0) * 60000;
      const left = Math.ceil((target - now) / 1000);
      if (left <= 0) return c.cdEnd || '00:00';
      const h = Math.floor(left / 3600), m = Math.floor(left % 3600 / 60), s = left % 60;
      return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : pad(m) + ':' + pad(s);
    }
    return String(c.text ?? '');
  }
  update(now, env, tw, th) {
    const c = this.clip, W = tw || this.eng.cw, H = th || this.eng.ch;      // taille de la zone cible (ou de l'image)
    // Compte à rebours « en attente » dans l'écran Préparation : il affiche son temps de départ et ne décompte qu'une fois à la sortie (comme une vidéo).
    const e = this.eng, waiting = e.staging && c.mode === 'countdown' && c.cdMode !== 'heure' && c.hold !== false && !(e.isLive && e.isLive(c.id));
    if (waiting) now = this.t0;
    else if (this.pausedAt && c.mode !== 'clock') now = this.pausedAt;        // pause : le compte à rebours et le bandeau se figent (l'horloge, elle, continue)
    const text = this.content(now);
    const scrolling = c.scroll && c.mode === 'text';
    const sig = scrolling ? '' : [W, H, text, c.font, c.size, c.bold, c.color, c.align, c.valign, c.outline, c.shadow, c.bg, c.bgColor, c.bgAlpha].join('|');
    if (!scrolling && sig === this.sig) return;
    this.sig = sig;
    const cv = this.cv, ctx = this.ctx;
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    ctx.clearRect(0, 0, W, H);
    let px = Math.max(4, (+c.size || 10) / 100 * H);
    const family = `"${String(c.font || 'Helvetica Neue').replace(/"/g, '')}", "Helvetica Neue", Arial, sans-serif`;
    ctx.font = `${c.bold ? '700' : '400'} ${px}px ${family}`;
    ctx.textBaseline = 'middle';
    ctx.direction = /[֐-ࣿ]/.test(text) ? 'rtl' : 'ltr';
    const lines = scrolling ? [text.replace(/\s*\n\s*/g, '   •   ')] : text.split('\n');
    if (!scrolling) {                     // zone étroite (totem) : on réduit la taille pour que la ligne la plus longue tienne
      const widest = Math.max(1, ...lines.map(l => ctx.measureText(l).width));
      if (widest > W * 0.92) { px = Math.max(4, px * W * 0.92 / widest); ctx.font = `${c.bold ? '700' : '400'} ${px}px ${family}`; }
    }
    const lh = px * 1.18, total = lines.length * lh, m = W * 0.04;
    let top = c.valign === 'top' ? m * 0.7 : c.valign === 'bottom' ? H - total - m * 0.7 : (H - total) / 2;
    const bg = hexToRgb(c.bgColor), bgCss = `rgba(${bg.map(v => Math.round(v * 255)).join(',')},${+c.bgAlpha || 0})`;
    if (c.bg === 'full') { ctx.fillStyle = bgCss; ctx.fillRect(0, 0, W, H); }
    if (c.bg === 'bar') { ctx.fillStyle = bgCss; ctx.fillRect(0, top - px * 0.28, W, total + px * 0.56); }
    ctx.fillStyle = c.color || '#fff';
    ctx.lineJoin = 'round';
    lines.forEach((line, i) => {
      const y = top + lh * (i + 0.5);
      let x;
      if (scrolling) {
        const tw = ctx.measureText(line).width, span = W + tw;
        const dist = ((now - this.t0) / 1000 * (+c.scrollSpeed || 1) * W * 0.15) % span;
        const rtl = ctx.direction === 'rtl';
        ctx.textAlign = 'left'; ctx.direction = 'ltr';
        x = rtl ? -tw + dist : W - dist;
      } else {
        ctx.textAlign = c.align === 'left' ? 'left' : c.align === 'right' ? 'right' : 'center';
        x = c.align === 'left' ? m : c.align === 'right' ? W - m : W / 2;
      }
      if (c.shadow) { ctx.shadowColor = 'rgba(0,0,0,.75)'; ctx.shadowBlur = px * 0.18; ctx.shadowOffsetY = px * 0.05; }
      if (c.outline) { ctx.strokeStyle = '#000'; ctx.lineWidth = px * 0.12; ctx.strokeText(line, x, y); ctx.shadowColor = 'transparent'; }
      ctx.fillText(line, x, y);
      ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
    });
    this.w = W; this.h = H; this.upload(cv); this.ready = true;
  }
}

const GEN_KIND = { uni: 0, degrade: 1, barres: 2, lignes: 3, plasma: 4, tunnel: 5, damier: 6, neige: 7, flash: 8, balayage: 9 };

export const FRAME_ANIMS = [['fixe', 'Fixe'], ['respire', 'Respiration'], ['comete', 'Comète qui tourne'], ['arcenciel', 'Arc-en-ciel'], ['pointilles', 'Pointillés qui défilent'], ['flash', 'Flash au tempo'], ['degrade', 'Dégradé qui tourne']];
const FRAME_ANIM_IDX = Object.fromEntries(FRAME_ANIMS.map(([k], i) => [k, i]));
/** Écrans choisis par un effet (frameZones vide = toutes les zones actives), au plus 16. */
function chosenZones(show, c) {
  const want = Array.isArray(c.frameZones) && c.frameZones.length ? new Set(c.frameZones) : null;
  return show.slices.filter(z => z.on && (!want || want.has(z.id))).slice(0, 16);
}
/** Géométrie des écrans pour les shaders « cadres » et « lumière » : rectangle tourné (zt 0) ou polygone (zt 1, points dans pts). */
function zoneGeom(zs) {
  const zt = [], zs0 = [], zc = [], ctr = [], half = [], rot = [], pts = [];
  for (const z of zs) {
    const q = zoneQuad(z), box = !q && (!z.shape || z.shape === 'rect' || z.shape === 'carre');
    ctr.push(z.src.x + z.src.w / 2, z.src.y + z.src.h / 2); half.push(z.src.w / 2, z.src.h / 2); rot.push(box ? (+z.src.rot || 0) * Math.PI / 180 : 0);
    if (box) { zt.push(0); zs0.push(0); zc.push(0); continue; }
    const g = shapeGroups(z)[0].map(([uu, vv]) => zonePoint(z, uu, vv));
    if (pts.length / 2 + g.length > 256) { zt.push(0); zs0.push(0); zc.push(0); continue; }
    zt.push(1); zs0.push(pts.length / 2); zc.push(g.length); for (const [x, y] of g) pts.push(x, y);
  }
  return { zt, zs0, zc, ctr, half, rot, pts };
}
function setZoneGeom(gl, u, g) {
  gl.uniform1iv(u['u_zt[0]'], g.zt); gl.uniform1iv(u['u_zs[0]'], g.zs0); gl.uniform1iv(u['u_zc[0]'], g.zc);
  gl.uniform2fv(u['u_zctr[0]'], g.ctr); gl.uniform2fv(u['u_zhalf[0]'], g.half); gl.uniform1fv(u['u_zrot[0]'], g.rot);
  if (g.pts.length && u['u_pts[0]']) gl.uniform2fv(u['u_pts[0]'], g.pts);
}

const LFX_MODE_IDX = { image: 0, color: 1, solo: 2 }, LFX_DIR_IDX = { h: 0, h2: 1, v: 2, v2: 3 };
/** Cadres des écrans en cours dans ce moteur : pour chaque écran entouré, {round, inset} (px) du cadre — le plus grand si plusieurs. */
function activeFrames(eng) {
  const out = new Map(), show = eng.show;
  for (const layer of eng.layers?.() || []) {
    const c = show.clips[eng.rt?.[layer.id]?.cur?.clipId];
    if (!c || c.type !== 'gen' || c.kind !== 'cadres' || layer.mute) continue;
    for (const z of chosenZones(show, c)) {
      const o = out.get(z.id) || { round: 0, inset: 0 };
      out.set(z.id, { round: Math.max(o.round, Math.max(0, +c.frameRound || 0)), inset: Math.max(o.inset, +c.frameInset || 0) });
    }
  }
  return out;
}
/** Effets lumière : intensité / couleur / phase de chaque écran (js/lightfx.js), peintes par le shader « light ». */
function drawLight(eng, c, now, env, W, H, src) {
  const gl = eng.gl, show = eng.show, comp = show.comp, p = eng.use('light'), u = p.u;
  const zs = chosenZones(show, c);
  gl.viewport(0, 0, W, H); gl.disable(gl.BLEND);
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  const t = ((src.pausedAt || now) - src.t0) / 1000, st = lightState(c, zs, comp, { beat: env.beat, t });
  gl.uniform2f(u.u_res, comp.w, comp.h); gl.uniform1i(u.u_n, zs.length);
  gl.uniform1i(u.u_mode, c.lfx === 'blackout' ? 0 : LFX_MODE_IDX[c.lfxMode] ?? 1);
  gl.uniform1i(u.u_sk, LFX_SPATIAL[c.lfx] || 0); gl.uniform1i(u.u_dir, LFX_DIR_IDX[c.lfxDir] ?? 0);
  gl.uniform1f(u.u_w, Math.min(1, Math.max(0.02, +c.lfxWidth || 0.2))); gl.uniform1f(u.u_cnt, 2 + Math.round((+c.lfxDensity || 0) * 14));
  if (zs.length) {
    setZoneGeom(gl, u, zoneGeom(zs));
    gl.uniform1fv(u['u_zI[0]'], st.map(s => s.I)); gl.uniform1fv(u['u_zph[0]'], st.map(s => s.ph)); gl.uniform3fv(u['u_zcol[0]'], st.flatMap(s => s.rgb));
    const fr = c.lfxFrames === false ? new Map() : activeFrames(eng);          // « S'arrêter au bord des cadres » (coché par défaut)
    gl.uniform1fv(u['u_zround[0]'], zs.map(z => fr.get(z.id)?.round || 0)); gl.uniform1fv(u['u_zinset[0]'], zs.map(z => fr.get(z.id)?.inset || 0));
  }
  eng.quad();
}

/** Cadres des écrans : contour de chaque zone choisie (toutes les zones actives si la liste est vide), en pixels de la composition. */
function drawFrames(eng, c, now, env, W, H, src) {
  const gl = eng.gl, show = eng.show, comp = show.comp, p = eng.use('frames'), u = p.u;
  const zs = chosenZones(show, c), g = zoneGeom(zs);
  gl.viewport(0, 0, W, H); gl.disable(gl.BLEND);
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  const speed = +c.speed || 0;                           // réglages en pixels de la composition
  gl.uniform2f(u.u_res, comp.w, comp.h); gl.uniform1i(u.u_n, zs.length); gl.uniform1i(u.u_anim, FRAME_ANIM_IDX[c.frameAnim] ?? 0);
  gl.uniform1f(u.u_t, c.sync ? (env.beat % 65536) * speed : ((src.pausedAt || now) - src.t0) / 1000 * speed); gl.uniform1f(u.u_beat, env.beat % 4096);
  gl.uniform1f(u.u_count, Math.max(1, Math.round(+c.density || 1)));
  gl.uniform1f(u.u_thick, Math.max(1, +c.frameThick || 12)); gl.uniform1f(u.u_glow, Math.max(0.5, +c.frameGlow || 0));
  gl.uniform1f(u.u_glowAmt, +c.frameGlow > 0 ? 0.85 : 0); gl.uniform1f(u.u_round, Math.max(0, +c.frameRound || 0)); gl.uniform1f(u.u_inset, +c.frameInset || 0); gl.uniform1f(u.u_clip, c.frameClip ? 1 : 0);
  gl.uniform3fv(u.u_a, hexToRgb(c.colorA)); gl.uniform3fv(u.u_b, hexToRgb(c.colorB));
  if (zs.length) setZoneGeom(gl, u, g);
  eng.quad();
}

class GenSource extends Base {
  constructor(eng, clip) { super(eng, clip); this.stretch = true; this.fbo = eng.gl.createFramebuffer(); this.fw = 0; this.fh = 0; }
  update(now, env, tw, th) {
    const gl = this.gl, eng = this.eng, c = this.clip, W = tw || eng.cw, H = th || eng.ch;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    if (this.fw !== W || this.fh !== H) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0);
      this.fw = W; this.fh = H;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, W, H);
    gl.disable(gl.BLEND);
    if (c.kind === 'cadres') { drawFrames(eng, c, now, env, W, H, this); this.w = W; this.h = H; this.ready = true; return; }
    if (c.kind === 'lumiere') { drawLight(eng, c, now, env, W, H, this); this.w = W; this.h = H; this.ready = true; return; }
    const p = eng.use('gen');
    const speed = +c.speed || 0;
    gl.uniform1i(p.u.u_kind, GEN_KIND[c.kind] ?? 0);
    gl.uniform1f(p.u.u_t, c.sync ? (env.beat % 65536) * speed : ((this.pausedAt || now) - this.t0) / 1000 * speed);   // en pause : le motif se fige
    gl.uniform1f(p.u.u_beat, env.beat % 4096);          // sans « TAP », le compte part de 1970 : trop grand pour la carte graphique, l'effet restait figé
    gl.uniform1f(p.u.u_scale, Math.max(0.05, +c.density || 1));
    gl.uniform1f(p.u.u_aspect, W / H);
    gl.uniform3fv(p.u.u_a, hexToRgb(c.colorA));
    gl.uniform3fv(p.u.u_b, hexToRgb(c.colorB));
    gl.uniform1f(p.u.u_transp, c.transp ? 1 : 0);
    eng.quad();
    this.w = W; this.h = H; this.ready = true;
  }
  dispose() { this.gl.deleteFramebuffer(this.fbo); super.dispose(); }
}

/** Flux d'une fenêtre capturée : choisi dans la régie (window.__ledStreams), relu par la sortie via la fenêtre qui l'a ouverte. */
export function directStream(id) {
  try { const s = window.__ledStreams?.[id]; if (s?.active) return s; } catch { /* pas dans la régie */ }
  try { const s = window.opener?.__ledStreams?.[id]; if (s?.active) return s; } catch { /* sortie ouverte à part */ }
  try { const s = window.parent !== window ? window.parent.__ledStreams?.[id] : null; if (s?.active) return s; } catch { /* cadre isolé */ }
  return null;
}
/** Capture du clip : lue directement quand c'est possible, sinon reçue de la régie par le relais (js/relay.js). */
export function sharedStream(id) { return directStream(id) || window.__ledRemote?.[id] || null; }

class ScreenSource extends Base {
  constructor(eng, clip) {
    super(eng, clip);
    const v = this.v = document.createElement('video');
    v.playsInline = true; v.muted = true; this.watchFrames(v);
    this.stream = null; this.checked = 0;
  }
  sound() { if (this.stream) applyAudio(this, this.v); }      // son de la fenêtre capturée (si Chrome l'a fourni)
  update(now) {
    if (now - this.checked > 500) {                       // la fenêtre peut être choisie, changée ou fermée à tout moment
      this.checked = now;
      const s = sharedStream(this.clip.id), live = s && s.active ? s : null;
      if (live !== this.stream) {
        this.stream = live; this.v.srcObject = live; this.ph = false;
        if (live) this.v.play().catch(() => {}); else this.ready = false;
      }
      if (!live && !this.ph && this.eng.role === 'preview') this.placeholder();
    }
    const v = this.v;
    if (this.stream && v.readyState >= 2 && v.videoWidth) { if (this.ph || this.freshFrame()) this.upload(v); this.ph = false; this.w = v.videoWidth; this.h = v.videoHeight; this.ready = true; }
  }
  /** Carton d'attente, dans la régie seulement (jamais sur le mur) : rappelle qu'il reste à choisir la fenêtre. */
  placeholder() {
    const W = this.eng.cw, H = this.eng.ch, cv = document.createElement('canvas'), ctx = cv.getContext('2d');
    cv.width = W; cv.height = H;
    ctx.fillStyle = '#15171c'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#f0b429'; ctx.lineWidth = Math.max(2, H / 120); ctx.setLineDash([H / 30, H / 45]);
    ctx.strokeRect(H * 0.06, H * 0.1, W - H * 0.12, H * 0.8);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f0b429'; ctx.font = `700 ${H * 0.085}px "Helvetica Neue", Arial, sans-serif`;
    ctx.fillText(this.clip.ppt ? 'PowerPoint en direct' : 'Fenêtre en direct', W / 2, H * 0.42, W * 0.8);
    ctx.fillStyle = '#ece9e2'; ctx.font = `400 ${H * 0.048}px "Helvetica Neue", Arial, sans-serif`;
    ctx.fillText('Clique sur « Choisir la fenêtre à afficher »', W / 2, H * 0.55, W * 0.8);
    ctx.fillText('dans les réglages de ce clip', W / 2, H * 0.62, W * 0.8);
    this.w = W; this.h = H; this.upload(cv); this.ready = true; this.ph = true;
  }
  dispose() { this.v.srcObject = null; super.dispose(); }   // on ne coupe pas le flux : il appartient à la régie
}

/* ---------- diaporama ---------- */
const FX_NONE = { bri: 1, con: 1, sat: 1, hue: 0, inv: 0, mirror: 0, pix: 0, rgb: 0, tint: '#ffffff', tintAmt: 0, strobe: 0, pulse: 0, zoom: 0, audio: 0 };
const FRAME_NONE = { scale: 1, x: 0, y: 0, rot: 0, cropL: 0, cropR: 0, cropT: 0, cropB: 0 };
/** Ordre aléatoire reproductible : la régie et la sortie tirent le même ordre à partir du même instant de lancement. */
function shuffled(n, seed) {
  let s = (Math.floor(seed) >>> 0) || 1;
  const rnd = () => { s += 0x6D2B79F5; let t = Math.imul(s ^ (s >>> 15), 1 | s); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** Diaporama : enchaîne images et vidéos de la médiathèque avec un fondu, dans sa propre texture.
 *  Tout se calcule à partir de l'instant de lancement (t0) : la régie et la sortie montrent la même diapositive au même moment.
 *  Une image dure `dur` secondes ; une vidéo est jouée en entier (sa durée, lue dans le fichier). */
class SlideshowSource extends Base {
  constructor(eng, clip) {
    super(eng, clip);
    this.stretch = this.premul = true;      // premul : couleurs déjà multipliées par leur transparence (dessinées dans son propre tampon)
    this.fbo = eng.gl.createFramebuffer(); this.fw = 0; this.fh = 0;
    this.subs = new Map();          // index de l'entrée → source image/vidéo
    this.durs = [];                 // durée des vidéos (s), connue dès la lecture des métadonnées
    this.readyAt = {};              // index → instant où l'image a été prête (le fondu attend l'image)
    this.probes = [];
    (clip.items || []).forEach((it, i) => {
      if (it.type !== 'video') return;
      const known = eng.fileDurs ||= new Map(); if (known.has(it.src)) this.durs[i] = known.get(it.src);      // déjà lue : même diapositive juste après une reconstruction
      const v = document.createElement('video');
      v.preload = 'metadata'; v.muted = true; v.src = it.src;
      v.addEventListener('loadedmetadata', () => { if (isFinite(v.duration) && v.duration > 0) { this.durs[i] = v.duration; known.set(it.src, v.duration); } shut(); });
      const shut = () => { if (v.src) { v.removeAttribute('src'); v.load(); } }; v.addEventListener('error', shut);      // durée lue : le lecteur est rendu, il gardait un décodeur par vidéo
      if (this.durs[i]) return shut();
      this.probes.push(v);
    });
  }
  itemDur(i) {
    const it = this.clip.items[i], d = Math.max(0.5, +this.clip.dur || 5);
    return it.type === 'video' && this.durs[i] ? Math.max(0.5, this.durs[i]) : d;
  }
  orderFor(cycle) {
    const n = this.clip.items.length;
    if (this.clip.order !== 'random') return Array.from({ length: n }, (_, i) => i);
    if (this.ordCycle !== cycle || this.ordN !== n) { this.ordCycle = cycle; this.ordN = n; this.ord = shuffled(n, this.t0 / 1000 + cycle * 7919); }
    return this.ord;
  }
  /** Où en est le diaporama à l'instant `now` : entrée affichée, instant de son début, entrée précédente (pour le fondu). */
  where(now) {
    const c = this.clip, n = c.items.length;
    let total = 0; for (let i = 0; i < n; i++) total += this.itemDur(i);
    let el = Math.max(0, (now - this.t0) / 1000), cycle = 0, finished = false;
    if (c.end === 'loop') { cycle = Math.floor(el / total); el -= cycle * total; }
    else if (el >= total) { el = total - 1e-3; finished = true; }
    const order = this.orderFor(cycle);
    let acc = 0;
    for (let k = 0; k < n; k++) {
      const d = this.itemDur(order[k]);
      if (el < acc + d || k === n - 1) {
        const prev = k > 0 ? order[k - 1] : (c.end === 'loop' && cycle > 0 ? this.orderFor(cycle - 1)[n - 1] : -1);
        const next = k + 1 < n ? order[k + 1] : (c.end === 'loop' ? this.orderFor(cycle + 1)[0] : -1);
        return { i: order[k], prev, next, startMs: this.t0 + (cycle * total + acc) * 1000, finished, progress: total > 0 ? (cycle * total + el) / (c.end === 'loop' ? total * (cycle + 1) : total) : 0, cycleProgress: total > 0 ? el / total : 0 };
      }
      acc += d;
    }
    return { i: order[0] ?? 0, prev: -1, next: -1, startMs: this.t0, finished, progress: 0, cycleProgress: 0 };
  }
  /** Source d'une entrée (créée au besoin) ; `startMs` ≠ null la démarre à cet instant (vidéo : lecture, calage si en retard). */
  sub(i, startMs) {
    const it = this.clip.items[i];
    let s = this.subs.get(i), old = null;
    // Vidéo tombée en erreur, ou illisible avec une copie prête depuis : rouverte comme celles des calques (Engine.source).
    if (s?.failed) { const k = this.clip.id + '#' + i, now = Date.now(); this.eng.reprise.fail(k, now); if (this.eng.reprise.due(k, now)) { this.eng.reprise.opened(k); old = s; s = null; } }
    else if (s?.noPicture && this.eng.videoUrl?.(it.src)) { old = s; s = null; }
    if (!s) {
      s = createSource(this.eng, { id: this.clip.id + '#' + i, type: it.type, src: it.src, end: 'hold', hold: false, speed: 1, fit: this.clip.fit });
      if (old) { s.adopt?.(old); startMs ??= old.startedAt; old.dispose(); }
      s.startedAt = null;
      this.subs.set(i, s);
    }
    if (startMs != null && s.startedAt !== startMs) { s.startedAt = startMs; s.pausedAt = this.pausedAt || 0; s.start(startMs); }      // pausedAt d'abord : start() cale la vidéo d'après lui
    return s;
  }
  /** Relancé ou repris après une pause : sa fin compte de nouveau. L'instant des fondus se décale avec le départ ; effacé, il faisait refaire son
   *  fondu à la diapositive en cours, donc un éclair noir à chaque reprise. */
  start(t0) { const d = t0 - this.t0; super.start(t0); this.endedSent = false; for (const k in this.readyAt) this.readyAt[k] += d; }
  /** Plus affiché : ses vidéos s'arrêtent et se taisent tout de suite ; elles continuaient jusqu'à leur fermeture. */
  rest() { for (const s of this.subs.values()) { s.rest?.(); s.level = 0; s.sound?.(); } }
  sound() { for (const [i, s] of this.subs) if (s.sound) { s.level = this.level * (this.mix?.[i] || 0); s.sound(); } }
  /** Lecteurs vidéo ouverts (Santé, cadence). */
  players() { return [...this.subs].filter(([, s]) => s.v).map(([i, s]) => ({ i, src: s, leaving: this.at != null && i !== this.at })); }
  update(now, env, tw, th) {
    const gl = this.gl, eng = this.eng, c = this.clip, W = tw || eng.cw, H = th || eng.ch, n = c.items?.length || 0;
    if (!n) { this.ready = false; return; }
    if (this.pausedAt) now = this.pausedAt;                                   // pause : le diaporama s'arrête sur la diapositive en cours
    const pos = this.where(now);
    this.prog = c.end === 'loop' ? pos.cycleProgress : pos.progress;
    const cur = this.sub(pos.i, pos.startMs); this.at = pos.i;
    if (cur.ready && this.readyAt[pos.i] == null) this.readyAt[pos.i] = Math.max(pos.startMs, now - 20);
    for (const k of Object.keys(this.readyAt)) if (+k !== pos.i) delete this.readyAt[k];
    const fade = Math.max(0, +c.fade || 0) * 1000;
    const f0 = this.readyAt[pos.i] ?? now;
    const t = cur.ready ? (fade > 0 ? Math.min(1, (now - f0) / fade) : 1) : 0;    // tant que l'image n'est pas prête, la précédente reste
    const prev = t < 1 && pos.prev >= 0 && pos.prev !== pos.i ? this.sub(pos.prev, null) : null;
    // On ne garde que l'entrée affichée, celle qui s'efface et la suivante (préchargée).
    const keep = new Set([pos.i, prev ? pos.prev : -1, pos.next]);
    for (const [i, s] of this.subs) if (!keep.has(i)) { s.dispose(); this.subs.delete(i); }
    if (pos.next >= 0 && pos.next !== pos.i && !this.subs.has(pos.next)) this.sub(pos.next, null);
    this.mix = { [pos.i]: cur.ready ? t : 0, ...(prev ? { [pos.prev]: 1 - t } : {}) };      // son : suit le fondu entre diapositives
    cur.pausedAt = this.pausedAt || 0;                                      // une vidéo du diaporama se met en pause avec lui
    cur.update(now, env, W, H);
    if (prev) { prev.pausedAt = this.pausedAt || 0; prev.update(now, env, W, H); }
    if (this.stale && !cur.ready && !prev?.ready) return;                   // diaporama modifié à l'antenne : l'ancienne image tient jusqu'à la première nouvelle
    this.stale = false;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    if (this.fw !== W || this.fh !== H) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0);
      this.fw = W; this.fh = H;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, W, H);
    gl.disable(gl.BLEND); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE);     // fondu enchaîné, comme entre deux clips
    const rect = { x: 0, y: 0, w: 1, h: 1, px: W, py: H, rot: 0, shape: 0 }, frame = { ...FRAME_NONE, fit: c.fit || 'contain' };
    if (prev && prev.ready) eng.drawSource({ src: prev }, frame, 1 - t, FX_NONE, env, rect);
    if (cur.ready && t > 0) eng.drawSource({ src: cur }, frame, t, FX_NONE, env, rect);
    gl.disable(gl.BLEND);
    this.w = W; this.h = H; this.ready = cur.ready || !!(prev && prev.ready);
    if (pos.finished && c.end === 'next' && !this.endedSent) { this.endedSent = true; eng.finished(c.id, this.t0); }
  }
  progress() { return this.prog || 0; }
  /** Moteur graphique arrêté : les vidéos du diaporama rendent aussi leur place. */
  release() { for (const s of this.subs.values()) s.release?.(); }
  dispose() {
    for (const s of this.subs.values()) s.dispose();
    this.subs.clear();
    for (const v of this.probes) { v.removeAttribute('src'); v.load(); }
    this.gl.deleteFramebuffer(this.fbo);
    super.dispose();
  }
}

const TYPES = { video: VideoSource, image: ImageSource, slideshow: SlideshowSource, camera: CameraSource, doc: DocSource, screen: ScreenSource, text: TextSource, gen: GenSource };

export function createSource(eng, clip) { const T = TYPES[clip.type]; return T ? new T(eng, clip) : null; }
/** Ce qui oblige à recréer la source (le reste se règle en direct). */
export function sourceSig(clip) {
  const src = clip.type === 'slideshow' ? (clip.items || []).map(i => i.type + ':' + i.src).join(',') : (clip.src || '');
  const audio = clip.type === 'camera' && clip.audio ? '|a:' + (clip.audioDeviceId || '*') : '';      // activer le son = rouvrir la source avec sa piste audio
  return clip.type + '|' + src + '|' + (clip.deviceId || '') + '|' + (clip.doc || '') + audio;
}
