/* Régie LED — fenêtre de sortie : à mettre en plein écran sur la sortie HDMI reliée au processeur LED.
 * Elle reçoit l'état de la régie (BroadcastChannel) et fait son propre rendu : si la régie est rechargée
 * ou fermée, la sortie continue d'afficher la dernière image demandée. */
import { Engine } from './engine.js';
import { lu } from './lu.js';
import { sharedStream, directStream, bufferedAhead } from './sources.js';
import { startReceiver } from './relay.js';
import { Meter, meterCtx, meterRunning } from './meter.js';
import { outputById, isDark } from './model.js';
import { Witness } from './witness.js';
import { Mirror, MIRROR_ASK } from './mirror.js';
import { Souffle, FULL_HD } from './ouvertures.js';
import { Calage, EVERY_MS, lagOf, shift } from './calage.js';
import { Relief } from './relief.js';
import { Cadence, previewRisk, budgetOf, lateAfter, rendererOf } from './cadence.js';

// Quelle sortie est cette fenêtre ? output.html = la principale (LED, mapping, son) ; output.html?out=<id> = une sortie secondaire
// (retour conférenciers, autre salle…) : toute la composition ou une zone en plein cadre, sans ses calques masqués, sans son.
const outId = new URLSearchParams(location.search).get('out') || 'main';
const isMain = outId === 'main';
const hint = document.getElementById('hint');
// Plein écran : celui demandé par la page, ou, dans l'application de bureau, la fenêtre native qui couvre tout l'écran.
const isFs = () => !!document.fullscreenElement || (!!window.regieDesktop && outerWidth >= screen.width && outerHeight >= screen.height);
let eng;
try { eng = new Engine({ role: 'output' }); }
catch (e) { hint.textContent = e.message; throw e; }
document.body.prepend(eng.canvas);
/* Enregistreur de diagnostic : les événements des vidéos de cette sortie partent avec le statut de chaque seconde. */
const evq = [];
eng.note = (m, d) => { if (evq.length < 60) evq.push([Date.now(), d ? `${m} (${d})` : m]); };

const bc = new BroadcastChannel('regie-led');
/* Cadence de dessin (cadence.js) : allégée seulement sur un PC à puce Intel dont les vidéos se figeraient. */
const cadence = new Cadence(previewRisk(rendererOf(eng.gl), window.regieDesktop), { lastResort: !!window.regieDesktop?.fluide, budget: budgetOf(rendererOf(eng.gl)) }); eng.cadence = cadence;
let state = null;
/* Moteur graphique arrêté : une photo récente tient la place le temps de la reconstruction (engine.rebuild), au lieu d'un mur noir. */
const relief = new Relief(eng.canvas);
/** Ce qui est demandé au mur : une photo prise avant un autre lancement (ou un noir) ne doit jamais réapparaître. */
let want = '', wantOf = null;
const wanted = () => {
  if (!state) return ''; if (wantOf === state) return want; wantOf = state;                       // recalculé à chaque nouvel état seulement
  const { show, live } = state;
  return (want = JSON.stringify([Object.entries(live.layers || {}).map(([k, L]) => [k, L.clipId, L.at || L.t0, show.clips[L.clipId]]), (show.scenes?.find(s => s.id === live.sceneId)?.layers || show.layers).map(l => [l.id, !!l.mute, l.opacity > 0, l.zone]), show.slices, show.comp, !!live.test, show.sceneId, outId]));
};
const dark = () => !state || isDark(state.live, eng.outId) || (isMain && (state.show.master?.opacity ?? 1) < 0.99);
let lostAt = 0;
eng.canvas.addEventListener('webglcontextlost', () => { lostAt = performance.now(); eng.note('moteur graphique arrêté'); relief.show(wanted(), dark(), lostAt); });
/** Tous les clips demandés ont-ils retrouvé leur image ? */
let drawnBuilt = 0;                                       // reconstruction du moteur (eng.rebuilt) déjà suivie d'un dessin complet
const redrawn = () => {
  if (eng.lost || !state || drawnBuilt !== (eng.rebuilt || 0)) return false;         // reconstruit mais rien de dessiné : pas encore prêt
  if (me()?.mode === 'retour') return [...eng.sources.values()].every(e => e.src.ready || e.src.noPicture);
  return eng.layers().every(l => {
    const rt = eng.rt[l.id]; if (!rt?.cur || eng.skipped(l, rt)) return !!rt;
    const s = eng.sources.get(rt.cur.sid)?.src; return !!s && (s.ready || !!s.noPicture);
  });
};
/** Tout est posé (aucune transition) sur les calques que cette sortie montre : bon moment pour une photo de secours. */
const settled = () => eng.layers().every(l => { const rt = eng.rt[l.id], id = eng.live?.layers?.[l.id]?.clipId; if ((rt?.cur?.clipId || null) !== (id && eng.show.clips[id] ? id : null)) return false; return !rt?.cur || eng.skipped(l, rt) || (rt.t >= 1 && !rt.prev); });
function reliefWatch(now) {
  if (relief.el) relief.watch(wanted(), dark(), redrawn(), now);
  if (!eng.lost) { if (lostAt && (redrawn() || now - lostAt > 15000)) { eng.note('moteur graphique : image revenue', `en ${Math.round(now - lostAt)} ms`); lostAt = 0; } return; }
  // Le navigateur n'a pas rendu la carte graphique : dernier recours, la page se recharge (au plus une fois toutes les 10 s).
  if (now - lostAt > 5000 && Date.now() - (+sessionStorage.getItem('relance') || 0) > 10000) { sessionStorage.setItem('relance', Date.now()); location.reload(); }
}
const me = () => (state ? outputById(state.show, outId) : null);
/** La sortie son choisie dans les Réglages existe-t-elle encore ? Sinon le son passe sur la sortie par défaut, et revient dessus dès
 *  qu'elle réapparaît (télé rallumée, câble rebranché). Sans autorisation micro, les identifiants sont masqués : on ne conclut rien. */
async function checkSink() {
  const want = eng?.sinkId;
  if (!want || !navigator.mediaDevices?.enumerateDevices) { if (eng) eng.sinkOk = true; return; }
  try {
    const outs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audiooutput' && d.deviceId);
    if (!outs.length) return;
    const ok = outs.some(d => d.deviceId === want);
    if (ok !== (eng.sinkOk !== false)) console.warn(ok ? 'Sortie son retrouvée : le son y revient.' : 'Sortie son choisie introuvable (débranchée ?) : son sur la sortie par défaut.');
    eng.sinkOk = ok;
  } catch { /* liste indisponible : on garde l'état actuel */ }
}
navigator.mediaDevices?.addEventListener?.('devicechange', checkSink);
/** Ordres qui n'attendent jamais la fin d'une pause du dessin : noir, son coupé, mire, pause, clip arrêté. */
let was = null; const souffle = new Souffle();
const urgent = (s, o) => {
  if (!o) return false; if (isDark(s.live, eng.outId) !== isDark(o.live, eng.outId) || !!s.live.mute !== !!o.live.mute || !!s.live.test !== !!o.live.test) return true;
  const L = s.live.layers || {}, P = o.live.layers || {}, ids = Object.keys({ ...L, ...P }); if (ids.some(k => L[k]?.clipId && L[k].clipId !== P[k]?.clipId)) return false;      // nouvelle colonne : la pause garde son rôle
  return ids.some(k => (L[k]?.clipId || null) !== (P[k]?.clipId || null) || (+L[k]?.pausedAt || 0) !== (+P[k]?.pausedAt || 0));
};
const apply = s => {
  if (!s?.show || !s.live) return;
  state = s; eng.setState(s.show, s.live);
  if (urgent(s, was)) souffle.cancel(); was = s;
  eng.videoUrl = src => state?.opt?.[src] || null;          // copies allégées choisies par la régie (même liste partout)
  if (eng.sinkId !== (s.show.audioOut || '')) { eng.sinkId = s.show.audioOut || ''; eng.sinkOk = true; checkSink(); }
  const o = me(); eng.hideLayers = new Set(o?.hidden || []); eng.silent = !isMain; eng.outId = o?.id || 'main';
  eng.only = o?.mode === 'retour' ? { retour: true } : o?.mode === 'zone' && s.show.slices.some(z => z.id === o.zoneId) ? { zone: o.zoneId } : null;
  if (o && !isMain) document.title = 'Régie LED — ' + o.name;
};

try { apply(JSON.parse(localStorage.getItem('regieLed.state'))); } catch { /* premier lancement */ }
bc.onmessage = e => {
  const m = e.data;
  if (m.t === 'state') apply(m);
  else if (m.t === 'audio') eng.audio = m.v;
  else if (m.t === 'status' && m.out && m.out !== outId) cadence.other(m.out, performance.now(), m.joue, m.lent, m.charge, m.mix, Date.now() - (m.mixAt || 0), m.poids, m.pause);
  else if (m.t === 'lecture' && m.out && m.out !== outId) cadence.other(m.out, performance.now(), m.joue, m.lent, m.charge, m.mix, Date.now() - (m.mixAt || 0), m.poids, m.pause);      // sans attendre le statut
  else if (m.t === 'bye' && m.out) { cadence.other(m.out, null); if (!cadence.others.size) eng.gate.alone(); }
  else if (m.t === 'ouvre' && m.out !== outId) { if (eng.gated) eng.gate.openedElsewhere(Date.now(), +m.n || 0, !!m.taille, Number.isFinite(m.col) ? m.col : null); }
  else if (m.t === 'cale' && !isMain) { if (Array.isArray(m.p)) { duMoment.clear(); for (const [k, lag] of m.p) if (Number.isFinite(lag)) duMoment.set(k, { lag, at: performance.now() }); } recaler(m.v); }
  else if (m.t === 'souffle' && m.out !== outId) { if (eng.gated) souffle.follow(Date.now()); }
  else if (m.t === 'ferme' && m.out !== outId) eng.gate.elsewhere(Date.now(), +m.n || 0);                          // file d'ouverture commune (ouvertures.js)
  else if (m.t === 'probleme') report(m);
  else if (m.t === 'reload') location.reload();          // la régie a un code plus récent que cette fenêtre
  else if (m.t === 'close' && m.out === outId && !isMain) window.close();   // cette sortie vient d'être supprimée dans la régie
};
/* Bouton « ⚑ Problème » de la régie : photos des 10 dernières secondes, puis quelques secondes de vidéo de cette sortie. */
const witness = new Witness();
/* Copie réduite du mur pour les aperçus de la régie (mirror.js) : canal à part, pour que les autres sorties ne la reçoivent pas. */
const mirrorBc = isMain ? new BroadcastChannel(MIRROR_ASK) : null, mirror = isMain ? new Mirror(eng) : null;
if (mirrorBc) mirrorBc.onmessage = e => { if (e.data?.ask) mirror.ask(performance.now()); };
async function report(m) {
  // Chaque preuve part dès qu'elle est prête : sur un PC qui rame, la vidéo ne doit pas attendre derrière les photos.
  const say = (t, x) => bc.postMessage({ t, id: m.id, out: outId, ...x });
  await Promise.allSettled([witness.film(m.secs || 8).then(blob => say('probleme-video', { blob })), witness.photos(p => say('probleme-photos', { photos: [p] }))]);
  say('probleme-fin');
}
/** Clips « fenêtre en direct » actuellement à l'écran : ceux dont il faut la capture. */
const liveScreens = () => (state ? Object.values(state.live.layers || {}).map(L => L.clipId).filter(id => state.show.clips[id]?.type === 'screen') : []);
const relay = startReceiver(liveScreens, id => !!directStream(id));
let version = 0;
fetch('/api/version').then(r => r.json()).then(j => { version = j.v || 0; }).catch(() => {});
/** Un clip « fenêtre en direct » est à l'écran mais cette fenêtre ne reçoit pas la capture de la régie. */
function missingCapture() {
  if (!state) return false;
  return Object.values(state.live.layers || {}).some(L => state.show.clips[L.clipId]?.type === 'screen' && !sharedStream(L.clipId));
}
bc.postMessage({ t: 'hello' });
window.__eng = eng;          // pour le diagnostic

/* Vumètres : niveau de chaque source qui joue ici (c'est ce que le mur entend), envoyé à la régie 10 fois par seconde.
 * `in` = niveau du signal de la source ; `out` = ce qui sort réellement (après le volume du clip et le fondu). */
const meters = new Map();    // clipId → {m, at}
setInterval(() => {
  const l = {};
  for (const [id, e] of eng.sources) {
    const s = e.src;
    if (!s.v) continue;
    let m = meters.get(id);
    if (!m || m.of !== (s.stream || s.v) || (!m.m.ok && Date.now() - m.at > 1000)) { m?.m.dispose(); m = { m: new Meter(s.stream || s.v), of: s.stream || s.v, at: Date.now() };      // « of » : une vidéo rouverte est un autre lecteur, l'ancien vumètre n'entendrait plus rien
      meters.set(id, m); }
    // Une vidéo partagée par plusieurs zones : le même niveau pour chacun de ses clips.
    const lv = m.m.ok ? { in: m.m.level(), out: 0 } : { in: -1, out: -1 };         // in -1 : pas de piste audio
    if (m.m.ok) lv.out = s.v.muted ? 0 : lv.in * (s.v.volume ?? 1);
    for (const c of eng.clipsOf ? eng.clipsOf(id) : [id]) l[c] = lv;
  }
  for (const id of [...meters.keys()]) if (!eng.sources.has(id)) { meters.get(id).m.dispose(); meters.delete(id); }
  if (meters.size && isMain) bc.postMessage({ t: 'levels', l, run: meterRunning() });
}, 100);

/* Santé de cette sortie, envoyée avec le statut chaque seconde :
 *  late    = images affichées en retard (saccades : plus de 28 ms, donc une image de retard à 60 Hz, et 1,7 × l'intervalle habituel) pendant la dernière seconde,
 *  maxMs   = pire intervalle entre deux images (ms), dropped = images de vidéo perdues par le décodeur pendant la seconde,
 *  videos  = vidéos en cours de lecture, heavy = celles plus grandes que du 1080p, heap = mémoire JavaScript de la fenêtre (Mo). */
const hl = { last: 0, d: [], work: [], frames: new Map(), at: 0 };
const p90 = a => { const x = [...a].sort((m, n) => m - n); return x.length ? Math.round(x[Math.min(x.length - 1, Math.floor(x.length * 0.9))] * 10) / 10 : null; };
/* Temps de la carte graphique par image (jauge « Marge ») : une image sur 12 seulement, pour ne rien coûter. Pas disponible sur
 * toutes les cartes (gpuMs reste alors null) ; abandonné à la première erreur. */
const gpuT = { gl: eng.gl, x: null, q: null, wait: [], ms: [], n: 0 };
const gpuReset = () => { gpuT.q = null; gpuT.wait = []; try { gpuT.x = eng.gl?.getExtension('EXT_disjoint_timer_query_webgl2') || null; } catch { gpuT.x = null; } };
gpuReset(); eng.canvas.addEventListener('webglcontextrestored', gpuReset);         // les mesures en attente appartenaient à l'ancien contexte
function gpuBegin() {
  const g = gpuT; if (!g.x || g.q || g.wait.length > 3 || ++g.n % 12) return;
  try { g.q = g.gl.createQuery(); g.gl.beginQuery(g.x.TIME_ELAPSED_EXT, g.q); } catch { g.x = null; }
}
function gpuEnd() {
  const g = gpuT; if (!g.x) return;
  try {
    if (g.q) { g.gl.endQuery(g.x.TIME_ELAPSED_EXT); g.wait.push(g.q); g.q = null; }
    const q = g.wait[0];
    if (q && g.gl.getQueryParameter(q, g.gl.QUERY_RESULT_AVAILABLE)) {
      const ns = g.gl.getQueryParameter(q, g.gl.QUERY_RESULT), bad = g.gl.getParameter(g.x.GPU_DISJOINT_EXT);
      g.wait.shift(); g.gl.deleteQuery(q);
      if (!bad && ns > 0 && ns < 1e9) { g.ms.push(ns / 1e6); if (g.ms.length > 20) g.ms.shift(); }
    }
  } catch { g.x = null; }
}
function healthSample() {
  const d = hl.d.splice(0), sorted = [...d].sort((a, b) => a - b), med = sorted[Math.floor(sorted.length / 2)] || 16.7;
  let dropped = 0, lost = 0, videos = 0; const heavy = [], stuck = [], vids = [], now = performance.now(), secs = hl.at ? (now - hl.at) / 1000 : 1, frames = new Map(); hl.at = now;
  for (const [id, e] of players()) {
    const v = e.src.v; if (e.src.idle) continue;                     // plus affichée : ce qu'elle perd ne se voit pas
    const q = v.getVideoPlaybackQuality?.(), total = q?.totalVideoFrames || 0;
    // Pertes de chaque vidéo à part : une vidéo qui vient d'être libérée ne fausse plus le total, et une vidéo accélérée (qui saute
    // des images d'elle-même) n'est pas comptée comme un manque de puissance (`lost`), sauf s'il en reste moins de 15 par seconde.
    const was = hl.frames.get(id), lostN = q?.droppedVideoFrames || 0, drop = was ? Math.max(0, lostN - was[1]) : 0, rate = e.src.rate ?? v.playbackRate;
    dropped += drop; const bad = drop > 0 && (rate * (rattrape(e.src) ? e.src.glisse || 1 : 1) <= 1 || (total - (was?.[0] || 0) - drop) / secs < 15); if (bad) lost += drop; frames.set(id, [total, lostN]);
    if (!v.paused && v.readyState >= 2 && !e.src.stream && vids.length < 20) {
      // Avance de lecture : près de la fin d'une boucle elle est courte, c'est normal (null = pas d'avis).
      const ahead = +bufferedAhead(v), left = v.duration - v.currentTime;
      vids.push({ id, name: e.src.clip?.name || 'vidéo', w: v.videoWidth, h: v.videoHeight, fps: was ? Math.max(0, Math.round((total - was[0]) / secs)) : 0, drop, rate, bad, ahead: left > ahead + 1 ? ahead : null });
    }
    // Bloquée : devrait jouer depuis plus de 2 s, mais attend sa prochaine image, deux mesures de suite.
    const wait = !v.paused && !v.ended && !e.src.stream && v.readyState < 3 && Date.now() - e.src.t0 > 2000;
    if (wait && e.src.waits) stuck.push(e.src.clip?.name || 'vidéo'); e.src.waits = wait;
    if (!v.paused && v.readyState >= 2) { videos++; if (v.videoWidth * v.videoHeight > 3000000) heavy.push(`${e.src.clip?.name || 'vidéo'} (${v.videoWidth}×${v.videoHeight})`); }
  }
  hl.frames = frames;
  const illisibles = [...new Set(Object.values(eng.rt).map(rt => rt.cur && eng.sources.get(rt.cur.sid || rt.cur.clipId)?.src).filter(s => s && (s.error || s.failed) && (!s.ready || s.failed || s.stale) && (s.noPicture || (s.badFor ||= now) && now - s.badFor > 1500 || eng.reprise.tries(s.key) > 1)).map(s => s.clip?.name || 'clip'))];
  return { late: d.filter(x => x > lateAfter(med, cadence.slow)).length, maxMs: Math.round(sorted.at(-1) || 0), frameMs: Math.round(med * 10) / 10,
    ...(cadence.announced(now) ? { allege: true, ...(cadence.announcedDeep(now) ? { profond: true } : {}), ...(cadence.calm && cadence.slow && !cadence.deep ? { calme: true } : {}), ...(cadence.lastResort && cadence.slow ? { sature: true } : {}) } : {}), dropped, lost, stuck: stuck.slice(0, 4), ...(illisibles.length ? { illisibles: illisibles.slice(0, 4) } : {}), videos, vids, workMs: p90(hl.work.splice(0)), gpuMs: p90(gpuT.ms.splice(0)), heavy: heavy.slice(0, 4), heap: Math.round((performance.memory?.usedJSHeapSize || 0) / 1048576), hidden: document.visibilityState !== 'visible' };
}
function loop(ts) {
  requestAnimationFrame(loop);
  if (!cadence.due(Number.isFinite(ts) ? ts : performance.now())) return;         // l'écran garde l'image précédente
  // Heure de l'image donnée par le navigateur (calée sur le rafraîchissement de l'écran), pas l'heure où ce code tourne : sur le
  // HP, un PC occupé décalait l'appel de quelques ms et comptait « 15 saccades/s » à 60 i/s, image la plus lente 29 ms (rien de visible).
  const tnow = Number.isFinite(ts) ? ts : performance.now(); if (hl.last) hl.d.push(tnow - hl.last); hl.last = tnow;
  if (!state) return;
  reliefWatch(performance.now()); if (eng.lost) { souffle.cancel(); hl.last = 0; return; }
  if (breathing()) { if (!breathT) { breathT = performance.now(); } hl.last = 0; return; }                                     // voulue : pas une saccade
  if (breathT) { eng._fpsT += performance.now() - breathT; breathT = 0; cadence.tick.seen = new Map(); }      // ni des images/s en moins, ni une puce saturée
  const t0 = performance.now(); gpuBegin();
  try { draw(); drawnBuilt = eng.rebuilt || 0; witness.tick(eng.canvas, t0); if (!relief.el && settled()) relief.tick(t0, wanted()); } finally { gpuEnd(); hl.work.push(performance.now() - t0); }
}
/** Pause commune du dessin (ouvertures.js) : toutes les sorties gardent leur image 0,6 s. Les vidéos continuent, le son aussi. */
let breathT = 0;
const shown = () => eng.held == null && eng.layers().every(l => { const rt = eng.rt[l.id], id = eng.live?.layers?.[l.id]?.clipId; return !id || (rt?.cur?.clipId === id && (rt.started || eng.skipped(l, rt))); });
function breathing() {
  if (!eng.gated) return false;
  const x = souffle.step(Date.now(), eng.gate, shown()); if (x !== 'debut') return x === 'pause';
  bc.postMessage({ t: 'souffle', out: outId }); eng.note('courte pause du dessin', 'la carte graphique rend la mémoire des vidéos fermées');
  return false;
}
function draw() {
  const c = eng.canvas, o = me();
  if (isMain) {
    const { w, h } = state.show.output;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    eng.frame();
    mirror.tick(performance.now());                        // avant present(), qui redessine toute la surface
    eng.present('output', w, h);
    return;
  }
  // Sortie secondaire : elle remplit son écran, quelle que soit sa résolution (bandes noires si les proportions diffèrent).
  const w = Math.max(2, Math.round(innerWidth * devicePixelRatio)), h = Math.max(2, Math.round(innerHeight * devicePixelRatio));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  eng.frame();
  if (o?.mode === 'retour') return eng.presentRetour(w, h, o);              // écran retour : fichiers marqués « retour » en entier + chrono
  const zone = o?.mode === 'zone' && state.show.slices.find(z => z.id === o.zoneId);
  if (zone) eng.present('zone', w, h, { zone, fit: true }); else eng.present('comp', w, h, { fit: true });
}
requestAnimationFrame(loop);
eng.gated = window.regieDesktop?.platform === 'win32' && window.regieDesktop.hwDecode !== false;      // file d'ouverture : seulement si la carte graphique décode, sous Windows
// Relance rapide d'une vidéo bloquée (sources.js, watchdog) : jamais sur une puce déjà débordée, chaque relance y coûte plus que l'attente.
let quick = true; Object.defineProperty(eng, 'quickNudge', { get: () => quick && eng.gated && !cadence.slow, set: v => { quick = v; } });
eng.follows = () => !isMain && performance.now() - (cadence.others.get('main')?.at ?? -Infinity) < 3000;      // la principale est ouverte et donne de ses nouvelles
eng.jouent = () => [...cadence.others].some(([id, o]) => o.plays && performance.now() - o.at < 3000 && state?.show.outputs.find(x => x.id === id)?.mode !== 'retour');      // un autre MUR montre une vidéo (l'écran retour a les siennes)
eng.murs = n => [...cadence.others.values()].reduce((a, o) => a + (performance.now() - o.at < 3000 ? Math.min(n, o.poids || 0) : 0), 0);      // les autres sorties ouvriront la même colonne ; une sortie « zone » n'en ouvre qu'une partie
eng.onNudge = () => cadence.nudged(performance.now());
eng.onVideoOpened = (n, taille, col) => { if (eng.gated) bc.postMessage({ t: 'ouvre', out: outId, n, taille, col }); };
eng.onVideoClosed = n => bc.postMessage({ t: 'ferme', out: outId, n });
/** Tous les lecteurs vidéo ouverts ici, ceux des diaporamas compris : [identifiant, { src }]. */
const leaves = id => !eng.demanded(id);      // plus affichée que par un calque qui s'efface, ou plus du tout
function players() { return [...eng.sources].flatMap(([id, e]) => (e.src.players ? e.src.players().map(p => [id + '#' + p.i, { src: p.src, leaving: p.leaving || leaves(id) }]) : e.src.v ? [[id, e]] : [])); }
/* Même vidéo au même endroit sur toutes les sorties (calage.js). */
const cleDe = s => [s.clip.src, Math.round(s.t0), s.seg().a, +s.clip.stop || 0, s.rate].join('|');
const reperes = () => [...eng.sources.values()].filter(({ src: s }) => s.v && s.t0 && s.seg && s.ready && !s.failed && !s.v.error && !s.idle && !s.stilled && !s.stale && !s.pausedAt && !s.v.paused && !s.v.ended && !(s.frozen?.())).map(({ src: s }) => { const { a, b } = s.seg();
  return { s, cle: cleDe(s), len: s.loops() ? b - a : Infinity, lag: lagOf({ t0: s.t0, at: s.v.currentTime, a, rate: s.rate }, Date.now()), moving: s.v.seeking || s.v.readyState < 3 }; });
let avant = new Map();      // seulement une vidéo régulière depuis deux relevés : une principale qui cale ne tire pas les autres en arrière
if (isMain) setInterval(() => { if (!cadence.others.size || eng.lost) return; const T = reperes(), R = T.filter(x => !x.moving), p = T.filter(x => !x.s.v.seeking).map(x => [x.cle, x.lag]), v = R.filter(x => Math.abs(shift(x.lag, avant.get(x.cle) ?? Infinity, x.len) || (avant.has(x.cle) ? 0 : 1)) < 0.1).map(x => [x.cle, x.lag]); avant = new Map(R.map(x => [x.cle, x.lag])); if (v.length || p.length) bc.postMessage({ t: 'cale', v, p }); }, EVERY_MS);      // p : retards du moment, même pas encore réguliers ; servent seulement à choisir l'heure d'un départ
/** Retard de la principale sur cette vidéo, d'après sa dernière annonce : une vidéo ouverte ou remontrée ici la rejoint du premier coup (sources.js, seekLate). */
const retards = new Map(), duMoment = new Map(); eng.together = () => [...cadence.others.values()].some(o => performance.now() - o.at < 5000);      // une sortie plantée ne dit pas « au revoir »
 if (!isMain) eng.lagHere = (s, now) => { const t = performance.now(), k = cleDe(s), vu = (M, ms) => { const x = eng.calage === false ? null : M.get(k); return x && t - x.at < ms ? x.lag : NaN; }, r = vu(retards, 5000), m = vu(duMoment, 1200), x = now ? m : r, y = now ? r : m; return Number.isFinite(x) ? x : Number.isFinite(y) ? y : now ? NaN : 0; };
/** Rattrapage en cours : ses images en moins ou en trop ne disent rien de la puce. Pas au-delà de quinze secondes, sinon une vraie surcharge resterait invisible. */
const rattrape = s => { const now = performance.now(); return ((s.glisse || 1) !== 1 || now - (s.glisseA || -Infinity) < 2500) && now - (s.glisseDu || 0) < 15000; };
const glisser = (s, k) => { if ((s.glisse || 1) === k) return; if ((s.glisse || 1) === 1) s.glisseDu = performance.now(), s.note('rejoint la sortie principale', `vitesse ×${k.toFixed(2)}`); s.glisse = k; s.glisseA = performance.now(); s.setClip(s.clip); };
function recaler(v) {
  if (eng.lost || eng.calage === false || !Array.isArray(v)) return; const ref = new Map(v), now = performance.now();
  for (const [k, r] of retards) if (now - r.at > 60000) retards.delete(k);
  for (const [k, lag] of v) if (Number.isFinite(lag)) retards.set(k, { lag, at: now });
  for (const x of reperes()) {
    if (!ref.has(x.cle)) continue; const s = x.s; if (s.calage?.cle !== x.cle) s.calage = Object.assign(new Calage(), { cle: x.cle });
    glisser(s, s.calage.step(now, shift(x.lag, ref.get(x.cle), x.len), x.moving, s.rate));
    if (s.calage.jump) { const by = s.calage.jump; s.calage.jump = 0; s.note('recalée sur la sortie principale', `${by > 0 ? '+' : ''}${by.toFixed(1)} s`); s.seekLate(); }
  }
}
setInterval(() => { const now = performance.now(); for (const { src: s } of eng.sources.values()) if (s.glisse && s.glisse !== 1) glisser(s, s.calage ? s.calage.idle(now) : 1); }, 1000);
/** Images par seconde du fichier, retenues : mesurées après huit images seulement, une colonne à 25 déjà vue comptait pour 30 à chaque lancement (15 dessins par seconde, puis 30). */
const rythmes = new Map(); const rythme = s => { if (s.native) rythmes.set(s.clip.src + '|' + s.rate, 1000 / s.native); return rythmes.get(s.clip.src + '|' + s.rate) || 0; };
/** Heure du contenu qui vient de changer : celle du lancement, la même sur toutes les sorties (chacune ne le remarque que jusqu'à 100 ms plus tard) ; sinon maintenant (calque arrêté, colonne qui a attendu). */
const depuisQuand = now => { const t = Math.max(0, ...Object.values(eng.live?.layers || {}).map(L => (L?.clipId && (+L.at || +L.t0)) || 0).filter(t => t <= now)); return now - t < 1500 ? t : now; };
let joue = false, enPause = false, dit = 0, ditMix = '', mixAt = 0, poids = 0;                                         // cette sortie joue une vidéo : dit aux autres, qui s'allègent aussi (cadence.js)
if (cadence.risk || window.regieDesktop?.fluide) setInterval(() => {
  const attend = [...eng.sources.values()].some(e => e.src.waiting);      // une colonne attend son tour : celle qui est au mur compte toujours, même « en train de s'effacer »
  const videos = players().filter(([, e]) => !e.src.stream && !e.src.idle).map(([id, e]) => {
    const v = e.src.v, playing = !v.paused && !v.ended && !v.error;
    const q = v.getVideoPlaybackQuality?.() || {}, total = q.totalVideoFrames || 0, ahead = +bufferedAhead(v) >= 1, rate = rythme(e.src);
    const held = e.src.meetAt > 0;      // image prête, départ à l'heure dite : pèse déjà
    return { id, seeking: v.seeking, pause: v.paused && !v.ended && !v.error, fin: v.duration - v.currentTime < 1.2, playing: playing || held, leaving: !attend && (e.leaving ?? leaves(id)), frames: total, starved: playing && (cadence.lastResort || !v.seeking) && v.readyState < 3 && ahead,      // réglage fluide : coincée en plein déplacement compte aussi (HP, quatre sorties en 4K : 10 s sans image, jamais vu comme saturé)
      kept: total - (q.droppedVideoFrames || 0), rate, ahead: ahead && !held && !rattrape(e.src), load: (v.videoWidth * v.videoHeight || (cadence.deep ? 1920 * 1080 : 0)) * Math.min(60, rate || 25) };
  });
  enPause = videos.some(v => v.pause); const now = videos.some(v => v.playing); if (now !== joue) { joue = now; bc.postMessage({ t: 'lecture', out: outId, joue, pause: enPause, lent: cadence.level, mix: cadence.mix, mixAt, poids, charge: cadence.asked || 0 }); }
  const p = Math.round(players().reduce((a, [, e]) => a + (e.src.opened && !e.src.stream ? (e.src.v.videoWidth * e.src.v.videoHeight || FULL_HD) / FULL_HD : 0), 0) * 10) / 10;
  if (p !== poids) { poids = p; if (eng.gated && !cadence.risk) bc.postMessage({ t: 'lecture', out: outId, joue, pause: enPause, lent: cadence.level, mix: cadence.mix, mixAt, poids, charge: cadence.asked || 0 }); }
  if (eng.gated && !cadence.risk) { eng.gate.sansPlace = eng.tightGap === 0; if (eng.tightGap) eng.gate.tightGap = eng.tightGap; eng.gate.weigh(Date.now(), poids + [...cadence.others.values()].reduce((a, o) => a + (performance.now() - o.at < 3000 ? o.poids : 0), 0)); }      // puce Intel : sa propre protection (cadence.deep). tightGap = 0 : essai sans
  eng.gate.heavy = eng.gated && cadence.deep;
  if (eng.lost || lostAt || document.hidden) return;                                           // moteur en reconstruction : des vidéos arrêtées n'y disent rien de la puce
  const mix = [...eng.sources].filter(([id, e]) => !e.src.idle && !leaves(id)).map(([, e]) => e.src.clip?.id).sort().join(); if (mix !== cadence.mix) { cadence.mix = mix; mixAt = depuisQuand(Date.now()); }      // sans les clips qui s'effacent : ce contenu-là n'existe plus après le fondu
  cadence.onScreen([screen.width, screen.height, screen.availLeft, screen.availTop, devicePixelRatio].join());
  const calme = me()?.mode === 'retour' && cadence.sansCalme !== true && [...eng.sources.values()].every(({ src: x }) => x.idle || x.clip?.type === 'image' || (x.clip?.type === 'text' && !x.clip.scroll));      // caméra, fenêtre, effet, diaporama, texte défilant : plein rythme
  if (cadence.calmer(performance.now(), calme)) { hl.d.length = 0; hl.last = 0; }
  cadence.breath = !!breathT; const why = cadence.watch(performance.now(), videos);
  if (cadence.lastResort && ((cadence.asked || 0) !== dit || cadence.mix !== ditMix)) { dit = cadence.asked || 0; ditMix = cadence.mix; bc.postMessage({ t: 'lecture', out: outId, joue, pause: enPause, lent: cadence.level, mix: cadence.mix, mixAt, poids, charge: dit }); }      // les autres sorties additionnent tout de suite
  if (!why) return;
  if (cadence.lastResort) bc.postMessage({ t: 'lecture', out: outId, joue, pause: enPause, lent: cadence.level, mix: cadence.mix, mixAt, poids, charge: cadence.asked || 0 });      // les autres sorties ralentissent tout de suite
  hl.d.length = 0; hl.last = 0;                                               // le changement de rythme n'est pas une saccade
  eng.note(`dessin ${cadence.slow ? 'allégé à ' + (cadence.deep ? 15 : 30) + ' images/s' : 'de nouveau à chaque image'}`, why);
}, 100);

setInterval(() => bc.postMessage({
  t: 'status', out: outId, durs: Object.fromEntries([...eng.sources.values()].filter(e => e.src.v && e.src.v.duration > 0 && isFinite(e.src.v.duration)).map(e => [e.src.clip.src, e.src.v.duration])), w: Math.round(innerWidth * devicePixelRatio), h: Math.round(innerHeight * devicePixelRatio), health: healthSample(), ev: evq.splice(0), joue, pause: enPause, lent: cadence.level, mix: cadence.mix, mixAt, poids, charge: cadence.asked || 0,
  fs: isFs(), fps: eng.fps, audioBlocked: !!eng.audioBlocked, cameraError: eng.cameraError || '',
  v: version, noCapture: missingCapture(), linked: !!window.opener,
  via: liveScreens().map(id => (directStream(id) ? 'direct' : window.__ledRemote?.[id] ? 'relais' : 'rien')).join(','), rtc: relay.states().join(' '),
}), 1000);
addEventListener('pagehide', () => bc.postMessage({ t: 'bye', out: outId }));
// Dépannage : état de cette fenêtre, lisible sur le serveur local (/api/diag).
setInterval(() => {
  const srcs = [...eng.sources].map(([id, e]) => ({ id, type: e.src.clip?.type, ready: !!e.src.ready, w: e.src.w, h: e.src.h, stream: !!e.src.stream, video: e.src.v ? e.src.v.readyState + '/' + e.src.v.videoWidth : '', frames: e.src.v?.getVideoPlaybackQuality?.().totalVideoFrames ?? null }));
  fetch('/api/diag?who=' + (isMain ? 'sortie' : 'sortie-' + outId), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    at: new Date().toISOString(), v: version, opener: !!window.opener, live: liveScreens(), via: liveScreens().map(id => (directStream(id) ? 'direct' : window.__ledRemote?.[id] ? 'relais' : 'rien')),
    rtc: relay.states(), sources: srcs, fps: eng.fps, size: innerWidth + 'x' + innerHeight, visible: document.visibilityState }) }).then(r => lu(r, true)).catch(() => {});
}, 3000);

/* Plein écran, curseur masqué, écran maintenu allumé */
let hintT;
function showHint() {
  clearTimeout(hintT);
  if (isFs()) return hint.classList.add('off');
  hint.classList.remove('off');
  hintT = setTimeout(() => hint.classList.add('off'), 8000);
}
function toggleFs() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
}
addEventListener('click', () => {
  // Un clic dans cette fenêtre autorise aussi le son des vidéos et la mesure du niveau (règle des navigateurs).
  if (eng.audioBlocked) { eng.audioBlocked = false; for (const e of eng.sources.values()) e.src.blocked = false; }
  meterCtx();
  if (!isFs()) toggleFs();
});
addEventListener('keydown', e => { if (e.key === 'f' || e.key === 'F') toggleFs(); });
document.addEventListener('fullscreenchange', showHint);
addEventListener('resize', showHint);
showHint();

let idleT;
addEventListener('mousemove', () => {
  document.body.classList.remove('idle');
  clearTimeout(idleT);
  idleT = setTimeout(() => document.body.classList.add('idle'), 2000);
});
document.body.classList.add('idle');

async function keepAwake() { try { await navigator.wakeLock?.request('screen'); } catch { /* refusé : sans gravité */ } }
keepAwake();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });
