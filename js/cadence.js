/* Régie LED — cadence de dessin d'une sortie. Normalement : à chaque rafraîchissement de l'écran (60 fois par seconde).
 *
 * Windows + puce Intel + vidéos décodées par la carte graphique : quand plusieurs fenêtres dessinent 60 fois par seconde, le dessin
 * occupe toute la file de travail de la puce et le décodeur n'a plus son tour. Les vidéos se figent toutes ensemble, dans toutes les
 * fenêtres, alors que leurs données sont là et que la sortie affiche toujours « 60 i/s » (HP Iris Xe, 24/12, avec quatre versions
 * d'Electron et deux pilotes). À 30 dessins par seconde, elles restent toutes fluides. Donc, sur ces ordinateurs seulement :
 *  - deux vidéos qui jouent, ou deux sorties ouvertes et une vidéo : 30 tout de suite, sans attendre le gel (vrais clips sur la télé :
 *    27 vidéos figées sur 33 sans allègement) ;
 *  - une seule vidéo sur une seule sortie : 60, et 30 dès qu'elle se fige avec des données en réserve, ou au premier fondu d'une vidéo
 *    à l'autre (les deux jouent alors ensemble).
 *  - une sortie sans vidéo (écran retour : chrono, texte) : 30 aussi dès qu'une AUTRE sortie en joue. Restée à 60, elle figeait le mur
 *    (24/12 : 21 lectures sur 21). Les sorties se disent donc entre elles si elles jouent une vidéo.
 *  - la fenêtre de la régie (loop dans app.js) : 30 tant qu'une sortie joue une vidéo. Sans cela, lancer six vidéos à froid les figeait
 *    3 fois sur 4 (jusqu'à 3,6 s) ; avec, 0 sur 4.
 * Retour à 60 seulement quand plus aucune vidéo ne joue nulle part depuis 10 s : jamais en pleine lecture, le gel reviendrait. */
export const FROZEN_MS = 400, STALLED_MS = 1500, REST_MS = 10000, KEPT_MIN = 0.9, KEPT_S = 3, NUDGES_MS = 10000, FORGET_MS = 600000, OTHER_MS = 3000, BACK_MS = 2500, HEAVY_MS = 1000, DEEP_TRY_MS = 300000, UNEVEN = 0.8, UNEVEN_S = 2, SCREEN_S = 4, SETTLE_MS = 1500, FIXED_N = 3, FINE_S = 2, FIXED_MS = 90000, QUICK_MS = 20000, QUICK_MAX = 600000, AGAIN_MS = 15000;
/** Charge (pixels décodés par seconde, toutes sorties) au-delà de laquelle une puce Intel intégrée ne suit plus à 60 dessins par seconde. HP Iris Xe, 25/12 :
 *  4 Full HD à 30 ou 2 à 60 passent (249 millions), 6 à 30 non (373 millions). Une puce plus faible est rattrapée par la mesure (saturated). */
export const BUDGET = 290e6;
/** Au-delà, 30 dessins par seconde sont encore trop : 15. HP, 26/12, six Full HD à 30 sur deux sorties (746 millions) : à 20 et 30 dessins par seconde, 3 à 20 images
 *  décodées par vidéo, la mémoire des vidéos fermées n'est plus jamais rendue et le moteur graphique s'arrête, même avec une colonne toutes les 8 s ; à 15, les
 *  douze vidéos sont décodées à 30 et plus aucun arrêt. En dessous, la mesure décide (six vidéos sur une sortie, 373 millions, tiennent à 30). */
export const DEEP_BUDGET = 560e6;

const CHOKED = 0.6, SLOW_AS = 14, MIN_GAP = 29, DEEP_GAP = 62, PREVIEW_GAP = 95;                   // ms entre deux dessins allégés : une image sur deux à 60 Hz, une sur quatre quand 30 est encore trop

/** Ordinateur concerné ? renderer = nom donné par WebGL ; desktop = window.regieDesktop (absent dans un navigateur). */
const intel = (renderer, desktop) => /Intel/i.test(renderer || '') && /Direct3D|D3D11/i.test(renderer || '') && desktop?.hwDecode !== false;
/** Réglage « fluide » (electron/graphique.js) : le décodeur n'attend plus l'écran, la sortie dessine toujours à chaque rafraîchissement. L'allègement à
 *  30 ne sert plus qu'à l'ancien décodeur (mode de compatibilité, navigateur). */
export const atRisk = (renderer, desktop) => !desktop?.fluide && intel(renderer, desktop);
/** Fenêtre de la régie : sur une puce Intel, ses aperçus passent à 30 tant qu'une sortie joue une vidéo ; la puce sert d'abord le mur. */
export const previewRisk = intel;
/** Charge à ne pas dépasser à 60 dessins par seconde ; Infinity si l'on ne sait pas (carte Intel Arc, jamais mesurée). */
export const budgetOf = renderer => (/Iris|UHD|HD Graphics/i.test(renderer || '') ? BUDGET : Infinity);
/** Nom de la carte graphique donné par WebGL ('' si inconnu). */
export const rendererOf = gl => { try { const x = gl.getExtension('WEBGL_debug_renderer_info'); return x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : ''; } catch { return ''; } };
/** Dessins par seconde attendus en cadence allégée sur un écran de `hz` : 30 à 60 Hz, 25 à 50 Hz. Fréquence inconnue (0) : 25, le plus bas des cas
 *  courants, pour ne pas alerter à tort. */
export const slowRate = (hz, deep = false) => (hz >= 20 ? hz / Math.ceil((deep ? DEEP_GAP : MIN_GAP) * hz / 1000) : deep ? 12.5 : 25);
/** Écart (ms) à partir duquel une image est en retard ; med = écart habituel. Allégé, un seul rafraîchissement manqué (50 ms au lieu de 33)
 *  se voit : le seuil est plus serré. */
export const lateAfter = (med, slow) => Math.max(28, med * (slow ? 1.4 : 1.7));

export class Cadence {
  /** lastResort = réglage fluide : 60 par défaut, 30 seulement quand la puce est vraiment saturée (saturated) ; retour à 60 dès que c'est plus léger. */
  constructor(risk, { lastResort = false, budget = Infinity, previews = false } = {}) { this.budget = budget; this.previews = previews; this.risk = !!risk; this.lastResort = lastResort; this.slow = false; this.last = 0; this.others = new Map(); this.seen = new Map(); this.playedAt = 0; this.backAt = -Infinity;
    this.own = false; this.nudges = []; this.tick = { at: 0, bad: 0, seen: new Map() }; this.limits = new Map(); this.lightAt = 0; this.heavyAt = 0;
    this.deep = this.ownDeep = false; this.deepLoad = Infinity; this.deepUntil = 0; this.deepTry = DEEP_TRY_MS; this.deepLight = 0; this.slowAt = 0; this.deepBack = -Infinity;
    this.calm = false; this.since = new Map(); this.quick = this.stay = null; this.breath = this.held = false; this.mix = ''; this.uneven = new Map(); this.fixed = new Map(); this.fine = 0; this.pace = { at: 0, n: 0, hz: 0, bad: 0, last: 0, gaps: [] }; }
  /** Une autre sortie vient de donner de ses nouvelles (statut de chaque seconde, ou lecture qui démarre / s'arrête) ou de se fermer
   *  (now = null). plays = elle joue une vidéo. */
  other(id, now, plays = false, slow = false, load = 0, mix = '', age = 0, poids = 0, pause = false) { if (now == null) this.others.delete(id); else this.others.set(id, { at: now, plays: !!plays, slow: !!slow, deep: +slow === 2, load: +load || 0, poids: +poids || 0, pause: !!pause, mix: String(mix || ''), mixAt: now - Math.max(0, +age || 0) }); }
  /** La fenêtre elle-même n'arrive plus à suivre l'écran ? Le poids des vidéos ne dit rien des diaporamas, textes et effets : trois sorties avec des diaporamas plein écran et UNE vidéo
   *  occupaient la puce à 90 %, 36 à 47 dessins irréguliers par seconde, et la vidéo s'arrêtait 1 à 2 s (HP, 26/12). Deux secondes de suite sous 80 % de la fréquence de
   *  l'écran : 30 réguliers. Fréquence = plus petit écart habituel entre deux rafraîchissements, juste même quand un sur deux manque (le meilleur rythme déjà vu, lui, pouvait être déjà mauvais).
   *  Retenu pour ce contenu précis (mix = clips à l'écran), pas pour les autres ; celui de TOUTES les sorties, elles partagent la même puce (sinon l'écran retour, toujours pareil, gardait tout le mur à 30 dix minutes après une colonne lourde). plays = une vidéo joue ici ou ailleurs. */
  irregular(now, plays) {
    const P = this.pace, dt = (now - P.at) / 1000;
    if (dt >= 1) { const r = P.n / dt; const g = P.gaps.sort((a, b) => a - b)[Math.floor(P.gaps.length * 0.1)]; if (g > 0) P.hz = Math.max(P.fresh > 0 ? 0 : P.hz * 0.9, 1000 / g); P.bad = !(P.fresh-- > 0) && dt < 2 && P.hz >= 45 && r > 5 && r < Math.min(60, P.hz) * UNEVEN ? P.bad + 1 : 0; P.at = now; P.n = 0; P.gaps = [];
      this.fine = plays && !this.slow && !P.bad && dt < 2 ? this.fine + 1 : 0; if (this.fine >= FINE_S) this.fixed.delete(this.mix); }
    if (!plays && !this.held) return null; const mix = this.joint(now);
    // Les autres sorties annoncent leur nouveau contenu un peu après : l'alerte donnée au lancement était retenue sous l'ANCIEN contenu des autres, le mur repassait à 60 trois secondes
    // plus tard et la vidéo s'arrêtait 1 à 2 s (HP, 26/12, 5 essais sur 5). L'alerte suit donc le contenu réuni, mais seulement vers ce qui était déjà à l'écran
    // quand elle a été donnée (chaque sortie dit depuis quand) : une colonne légère cliquée juste après n'est pas condamnée à la place de la lourde.
    const A = this.alarm; if (A && now - A.at < SETTLE_MS && A.own === this.mix && A.mix !== mix && [...this.others.values()].every(o => now - o.at >= OTHER_MS || o.mixAt <= A.at)) { this.uneven.set(mix, this.uneven.get(A.mix) || { at: A.at, forget: FORGET_MS }); if (A.created) this.uneven.delete(A.mix); this.fixed.get(this.mix)?.set.delete(A.mix); this.fixed.get(this.mix)?.set.add(mix); A.mix = mix; }
    // Contenu d'ici qui a été trop lourd avec trois contenus différents ailleurs, sans jamais être fluide entre-temps : c'est lui qui pèse. Sinon chaque nouvelle colonne réessayait 60.
    // Provisoire (une minute et demie, puis de plus en plus) : des colonnes courtes, lourdes une fois sur deux, donnent la même impression.
    // Trois fenêtres : ce contenu-là, toujours au mur, n'est pas oublié en pleine lecture. À la dixième minute la sortie remontait à 60 et la vidéo s'arrêtait une seconde (HP, 27/12). On réessaie au contenu suivant, sur
    // n'importe quelle sortie : jugée sur elle seule, une sortie qui ne change jamais (écran retour) gardait tous les murs à 30 pour la soirée. En pause, il est toujours là.
    const reste = x => this.own && this.others.size >= 2 && x.pour === mix && now - (x.vu ?? -Infinity) < SETTLE_MS;
    const F = this.fixed.get(this.mix); if (F && F.set.size >= FIXED_N && (now - F.at < F.wait || reste(F))) { F.vu = now; F.pour = mix; return 'contenu déjà trop lourd'; }
    const u = this.uneven.get(mix), known = !!u && (now - u.at < u.forget || reste(u));
    if (known) { u.vu = now; u.pour = mix; } if (known) return 'contenu déjà trop lourd';
    if (!plays || this.slow || P.bad < UNEVEN_S) return null;
    if (this.mix) { const f = this.fixed.get(this.mix) || { set: new Set(), wait: FIXED_MS }; if (now - f.at >= FORGET_MS * 2) { f.set.clear(); f.wait = FIXED_MS; } if (f.set.size >= FIXED_N) f.wait = Math.min(FORGET_MS, f.wait * 2); f.set.add(mix); f.at = now; this.fixed.set(this.mix, f); if (this.fixed.size > 50) this.fixed.delete(this.fixed.keys().next().value); }
    this.alarm = { at: now, own: this.mix, mix, created: !u };
    this.uneven.set(mix, { at: now, forget: u && now - u.at < u.forget * 2 ? Math.min(3600000, u.forget * 2) : FORGET_MS }); if (this.uneven.size > 200) this.uneven.delete(this.uneven.keys().next().value);
    return 'dessin irrégulier à 60 images/s';
  }
  /** Contenu à l'écran, toutes sorties réunies. */
  joint(now) { return [this.mix, ...[...this.others].filter(([, o]) => now - o.at < OTHER_MS).map(([id, o]) => id + ':' + o.mix).sort()].join('|'); }
  /** Fenêtre passée sur un autre écran : sa fréquence est à mesurer de nouveau (une télé à 30 Hz passait pour un dessin irrégulier). Le nouveau rythme peut arriver un peu après : trois secondes sans juger. */
  onScreen(sig) { if (this.screen !== undefined && sig !== this.screen) Object.assign(this.pace, { at: 0, n: 0, hz: 0, bad: 0, gaps: [], fresh: SCREEN_S }); this.screen = sig; }
  /** À annoncer aux autres sorties : 0 = normal, 1 = 30 dessins par seconde, 2 = 15. */
  get level() { return this.ownDeep ? 2 : this.own ? 1 : 0; }
  /** À appeler plusieurs fois par seconde. videos = [{ id, frames, playing, starved }] ; starved = attend une image alors que ses données
   *  sont chargées. Rend la raison d'un changement de cadence, sinon null. */
  watch(now, videos) {
    if (!this.risk) return null;
    if (this.lastResort) return this.saturated(now, videos);
    if (this.previews) this.deep = [...this.others.values()].some(o => o.deep && now - o.at < OTHER_MS);      // les sorties à 15 : les aperçus à 10, la puce sert d'abord le mur
    const seen = new Map(); let frozen = false;
    for (const v of videos) {
      const was = this.seen.get(v.id), same = was && was.frames === v.frames && v.playing && v.starved;
      const at = same ? was.at : now; seen.set(v.id, { frames: v.frames, at });
      if (now - at >= FROZEN_MS) frozen = true;
    }
    this.seen = seen;
    const playing = videos.filter(v => v.playing).length, open = [...this.others.values()].filter(o => now - o.at < OTHER_MS), elsewhere = open.some(o => o.plays);
    if (playing || elsewhere) this.playedAt = now;
    if (this.slow) { if (now - this.playedAt < REST_MS) return null; this.slow = false; this.backAt = now; return 'plus de vidéo'; }
    if (!playing && !elsewhere) return null;
    const why = frozen ? 'vidéo figée' : !playing ? 'vidéo sur une autre sortie' : open.length ? 'plusieurs sorties' : playing > 1 ? 'plusieurs vidéos' : null;
    if (why) this.slow = true;
    return why;
  }
  /** Le lecteur vient de débloquer une vidéo figée (sources.js, watchdog). Une fois : simple accroc. Deux fois en dix secondes : puce saturée. */
  nudged(now) { if (!(now - this.nudges.at(-1) < 300)) this.nudges.push(now); if (this.nudges.length > 20) this.nudges.shift(); }                  // six vidéos relancées au même instant : un seul accroc
  /** Réglage fluide. Saturée = deux vidéos débloquées en dix secondes, une vidéo arrêtée 1,5 s, ou, trois secondes de suite, moins d'images
   *  affichées que l'allègement n'en donnerait : 30 par seconde au plus, moins 10 % de marge (HP, 25/12 : une vidéo à 60 sous 27 ; six vidéos à 30 qui n'en
   *  affichaient que 25, avec des arrêts de 0,3 à 0,7 s, alors que la bêta 26 les décodait toutes).
   *  Vidéo sous 20 images par seconde : moitié seulement. Dessiner moins souvent n'y gagne rien (quatre sorties en 4K sur le HP : 3 essais réussis sur 6
   *  avec le seuil plein, 6 sur 6 avec la moitié).
   *  videos : en plus, kept = images décodées à temps, rate = images par seconde du fichier, load = pixels par seconde.
   *  La charge qui a saturé est retenue (par nombre d'autres sorties) : on n'y retourne pas à 60, mais toute charge plus légère y a droit. */
  saturated(now, videos) {
    const play = videos.filter(v => v.playing), load = play.reduce((a, v) => a + (v.load || 0), 0), open = [...this.others.values()].filter(o => now - o.at < OTHER_MS);
    const key = open.filter(o => o.plays).length;
    // Une charge trop lourde avec moins de sorties l'est aussi avec plus de sorties.
    const known = load > 0 && [...this.limits].find(([k, l]) => k <= key && now - l.at < l.forget && load >= l.load * 0.95)?.[1];
    const tout = this.joint(now), brief = this.quick && open.length >= 2 && now < this.quick.until && load >= this.quick.load * 0.95 && (this.quick.mix === tout || this.quick.wait > QUICK_MS);      // alerte rapide encore valable : pour ce contenu, et pour toute charge pareille seulement si elle s'est confirmée
    if (!known && !brief) this.heavyAt = 0; else this.heavyAt ||= now;
    this.nudges = this.nudges.filter(t => now - t < NUDGES_MS);
    // Trop lourd d'avance : 30 dès le lancement, sans attendre les premières images perdues. Sans les vidéos qui s'effacent (fondu).
    this.asked = Cadence.loadOf(videos); const over = this.asked > 0 && this.asked + open.reduce((a, o) => a + o.load, 0) > this.budget;
    const total = this.asked + open.reduce((a, o) => a + o.load, 0); let why = null, lost = false, quick = false; const seen = new Map();
    for (const v of play) { const w = this.seen.get(v.id), at = w && w.frames === v.frames && v.starved && v.frames > 2 ? w.at : now; seen.set(v.id, { frames: v.frames, at }); if (now - at >= STALLED_MS) why = 'vidéo figée'; }
    this.seen = seen;
    const since = new Map(); for (const v of play) since.set(v.id, v.seeking || v.leaving || (v.ahead === false && !v.fin) || !(v.frames > 2) ? now : this.since.get(v.id) ?? now); this.since = since;      // joue vraiment, sans rien d'autre, depuis : une seconde où elle s'ouvre (sans image encore), attend l'heure du départ, saute ou s'efface ne dit rien de la puce
    if (this.nudges.length >= 2) why = 'vidéos bloquées plusieurs fois';
    const T = this.tick, dt = (now - T.at) / 1000;
    if (dt >= 1) {
      let bad = false, choked = false, early = false; const s = new Map(), f = new Map();
      for (const v of play) { s.set(v.id, v.kept); f.set(v.id, v.frames); const k = T.seen.get(v.id), g = T.frames?.get(v.id); if (g != null && dt < 2 && v.rate > 0 && v.ahead !== false && (v.frames - g) / dt < Math.min(30, v.rate) * (v.rate < 20 ? KEPT_MIN / 2 : CHOKED)) choked = true; if (k != null && dt < 2 && v.rate > 0 && v.ahead !== false && (v.kept - k) / dt < Math.min(30, v.rate) * (v.rate < 20 ? KEPT_MIN / 2 : KEPT_MIN)) { bad = true; early = true; } }
      // Toutes les vidéos jouent depuis plus d'une seconde : pas de colonne en train de changer, la charge retenue est celle qui reste au mur.
      early &&= !this.breath && [...since.values()].every(t => now - t >= dt * 1000 + 300);
      T.at = now; T.seen = s; T.bad = bad ? T.bad + 1 : 0; T.frames = f; T.choked = choked ? (T.choked || 0) + 1 : 0;
      if (T.bad >= KEPT_S && !this.slow) why ||= 'trop d’images perdues';
      // Trois fenêtres ou plus : la première seconde de pertes annonce l'arrêt de la vidéo, 1 à 2 s plus tard (HP, 27/12, arrêts de plus de 0,4 s : 5 essais sur 55 en attendant trois secondes, 3 sur 54
      // deux, 0 sur 54 une seule). Mais une seconde peut n'être qu'un accroc : mémoire à part, 20 s, triplée seulement si les pertes reviennent dès le retour à 60 (vraie surcharge).
      else if (early && !this.slow && open.length >= 2 && !why) { const q = this.quick, again = q && now - this.backAt < AGAIN_MS && load >= q.load * 0.9, wait = again ? Math.min(QUICK_MAX, q.wait * 3) : QUICK_MS; this.quick = { load, mix: tout, wait, until: now + wait }; why = 'premières images perdues'; quick = true; } else if (T.choked >= KEPT_S) lost = true;      // à 15 dessins une vidéo à 30 ne montre plus que la moitié de ses images : seulement si le décodeur lui-même n'y arrive plus
    }
    this.held = videos.some(v => v.pause) || open.some(o => o.pause);      // un chrono seul n'a pas de vidéo : la pause des murs compte pour lui aussi
    const jerky = this.irregular(now, play.length > 0 || key > 0);
    if (jerky && !this.own) { this.own = true; why ||= jerky; }
    else if (over && !this.own) { this.own = true; why ||= 'charge trop lourde pour 60 images/s'; }
    else if (why && !this.own) { this.own = true; if (load > 0 && !quick) { const p = this.limits.get(key), again = p && now - p.at < p.forget * 2 && load >= p.load * 0.9; this.limits.set(key, { load, at: now, forget: again ? Math.min(3600000, p.forget * 2) : FORGET_MS }); } }      // encore saturée au nouvel essai : le suivant attendra deux fois plus
    else if (!this.own && (known || brief) && now - this.heavyAt >= HEAVY_MS) {                      // pas pendant un fondu, où deux colonnes jouent ensemble
      this.own = true; why = 'charge déjà trop lourde'; }
    if (this.own && !why) {                                    // plus léger (moins de vidéos, plus petites, sortie fermée) depuis 3 s : on réessaie à 60
      if (known && (this.budget === Infinity || load >= this.budget * 0.8)) known.at = now;      // charge que cette puce tient d'habitude : un accroc isolé ne la condamne pas pour la soirée
      // Même règle pour une charge : retenue tant que le même contenu est là (fondu fini), en pause aussi, réessayée au contenu suivant.
      const poids = videos.filter(v => v.playing || v.pause).reduce((a, v) => a + (v.load || 0), 0), seules = open.length >= 2 && poids > 0 && !play.some(v => v.leaving), H = this.stay;
      if (seules && (known || brief)) this.stay = { mix: tout, load: poids };
      const reste = seules && H && H.mix === tout && poids >= H.load * 0.95;
      if (known || brief || reste || over || jerky) this.lightAt = 0; else this.lightAt ||= now;            // toujours là : pas oubliée, sinon un essai à 60 toutes les dix minutes
      if (this.lightAt && now - this.lightAt >= OTHER_MS) this.own = false;
    } else this.lightAt = 0;
    const was = this.deep, deepWhy = this.deeper(now, total, open, lost);
    const slow = this.own || this.deep || open.some(o => o.slow);
    if (slow === this.slow) { if (was !== this.deep) { T.bad = T.choked = 0; this.nudges = []; } return was !== this.deep ? deepWhy : null; }
    this.slow = slow; T.at = now; T.seen = new Map(play.map(v => [v.id, v.kept])); T.frames = new Map(play.map(v => [v.id, v.frames]));      // seconde neuve : à cheval sur deux rythmes, elle comptait des pertes qui n'existent plus
     T.bad = T.choked = 0; this.nudges = []; if (slow) this.slowAt = now; else this.backAt = now;
    return slow ? deepWhy || why || 'autre sortie ralentie' : 'charge plus légère';
  }
  /** 30 dessins par seconde sont encore trop ? hurt = des images sont perdues à 30 (true ou la raison). La charge qui l'a montré est retenue : la colonne suivante, aussi
   *  lourde, reste à 15 ; 30 est réessayé après 5 min, puis de plus en plus rarement. Un accroc sur une charge que la puce tient à 60 (sous BUDGET) ne compte pas. Seulement sur une puce mesurée. */
  deeper(now, total, open, hurt) {
    if (now > this.deepUntil) this.deepLoad = Infinity;
    if (hurt && !this.deep && this.asked > 0 && total >= this.budget) { this.deepLoad = total; this.deepTry = this.deepUntil && now - this.deepUntil < this.deepTry ? Math.min(3600000, this.deepTry * 2) : DEEP_TRY_MS; this.deepUntil = now + this.deepTry; }
    const heavy = this.budget < Infinity && this.asked > 0 && ((total > DEEP_BUDGET && open.length > 0) || total >= this.deepLoad * 0.95), was = this.deep; let why = null;
    if (heavy) { this.deepLight = 0; if (!this.ownDeep) { this.ownDeep = true; why = hurt ? 'encore trop d’images perdues à 30' : 'charge trop lourde pour 30 images/s'; } }
    else if (this.ownDeep) { this.deepLight ||= now; if (now - this.deepLight >= OTHER_MS) { this.ownDeep = false; this.deepLight = 0; } }
    this.deep = this.ownDeep || open.some(o => o.deep); if (was && !this.deep) { this.deepBack = now; why = 'charge plus légère'; }
    return why || (this.deep ? 'autre sortie très ralentie' : null);
  }
  /** Charge demandée par ces vidéos (pixels par seconde), sans celles qui s'effacent. Une vidéo lente compte comme si elle allait à SLOW_AS :
   *  la montrer coûte à chaque dessin, quelle que soit sa vitesse (HP, 26/12, 4K à 10 dans trois fenêtres nues : 0 image par seconde à plein rythme, 10 sur 10 à 15 dessins).
   *  Deux sorties avec deux 4K tiennent à 30, trois non. */
  static loadOf(videos) { return videos.reduce((a, v) => a + (v.playing && !v.leaving ? (v.load || 0) * (v.rate > 0 && v.rate < SLOW_AS ? SLOW_AS / v.rate : 1) : 0), 0); }
  /** Rythme allégé à annoncer à la Santé : encore un peu après le retour à 60, le temps que la moyenne d'images/s remonte. */
  announced(now) { return this.slow || now - this.backAt < BACK_MS; }
  announcedDeep(now) { return this.deep || (this.calm && this.slow) || now - (this.calmBack ?? -Infinity) < BACK_MS || now - this.deepBack < BACK_MS; }
  /** calm = écran retour sans aucune vidéo : quand la puce est chargée, 15 dessins par seconde lui suffisent (chrono, textes) et laissent la place aux murs. HP, 26/12, trois sorties, six vidéos :
   *  la puce passait 80 % de son temps à dessiner, une vidéo du mur s'arrêtait 1 à 2 s une fois sur deux. */
  calmer(now, oui) { if (oui === this.calm) return false; if (!oui && this.slow) this.calmBack = now; this.calm = oui; return this.slow; }
  /** Faut-il dessiner à ce rafraîchissement ? ts = heure de l'image donnée par le navigateur. */
  due(ts) { if (this.risk && this.lastResort) { const P = this.pace; P.n++; if (ts - P.last > 3 && P.gaps.length < 300) P.gaps.push(ts - P.last); P.last = ts; } if (this.slow && ts - this.last < (this.deep || this.calm ? (this.previews ? PREVIEW_GAP : DEEP_GAP) : MIN_GAP) && ts >= this.last) return false; this.last = ts; return true; }
}
