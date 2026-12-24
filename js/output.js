/* Régie LED — fenêtre de sortie : à mettre en plein écran sur la sortie HDMI reliée au processeur LED.
 * Elle reçoit l'état de la régie (BroadcastChannel) et fait son propre rendu : si la régie est rechargée
 * ou fermée, la sortie continue d'afficher la dernière image demandée. */
import { Engine } from './engine.js';
import { sharedStream, directStream, bufferedAhead } from './sources.js';
import { startReceiver } from './relay.js';
import { Meter, meterCtx, meterRunning } from './meter.js';
import { outputById } from './model.js';
import { Witness } from './witness.js';
import { Mirror, MIRROR_CHANNEL } from './mirror.js';
import { Cadence, atRisk, lateAfter, rendererOf } from './cadence.js';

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
eng.note = m => { if (evq.length < 60) evq.push([Date.now(), m]); };

const bc = new BroadcastChannel('regie-led');
/* Cadence de dessin (cadence.js) : allégée seulement sur un PC à puce Intel dont les vidéos se figeraient. */
const cadence = new Cadence(atRisk(rendererOf(eng.gl), window.regieDesktop));
let state = null;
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
const apply = s => {
  if (!s?.show || !s.live) return;
  state = s; eng.setState(s.show, s.live);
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
  else if (m.t === 'status' && m.out && m.out !== outId) cadence.other(m.out, performance.now(), m.joue);
  else if (m.t === 'lecture' && m.out && m.out !== outId) cadence.other(m.out, performance.now(), m.joue);      // sans attendre le statut
  else if (m.t === 'bye' && m.out) cadence.other(m.out, null);
  else if (m.t === 'probleme') report(m);
  else if (m.t === 'reload') location.reload();          // la régie a un code plus récent que cette fenêtre
  else if (m.t === 'close' && m.out === outId && !isMain) window.close();   // cette sortie vient d'être supprimée dans la régie
};
/* Bouton « ⚑ Problème » de la régie : photos des 10 dernières secondes, puis quelques secondes de vidéo de cette sortie. */
const witness = new Witness();
/* Copie réduite du mur pour les aperçus de la régie (mirror.js) : canal à part, pour que les autres sorties ne la reçoivent pas. */
const mirrorBc = isMain ? new BroadcastChannel(MIRROR_CHANNEL) : null, mirror = isMain ? new Mirror(eng) : null;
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
    if (!m || (!m.m.ok && Date.now() - m.at > 1000)) { m?.m.dispose(); m = { m: new Meter(s.stream || s.v), at: Date.now() }; meters.set(id, m); }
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
try { gpuT.x = eng.gl?.getExtension('EXT_disjoint_timer_query_webgl2') || null; } catch { /* pas disponible */ }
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
  for (const [id, e] of eng.sources) {
    const v = e.src.v; if (!v || e.src.idle) continue;                     // plus affichée : ce qu'elle perd ne se voit pas
    const q = v.getVideoPlaybackQuality?.(), total = q?.totalVideoFrames || 0;
    // Pertes de chaque vidéo à part : une vidéo qui vient d'être libérée ne fausse plus le total, et une vidéo accélérée (qui saute
    // des images d'elle-même) n'est pas comptée comme un manque de puissance (`lost`), sauf s'il en reste moins de 15 par seconde.
    const was = hl.frames.get(id), lostN = q?.droppedVideoFrames || 0, drop = was ? Math.max(0, lostN - was[1]) : 0, rate = v.playbackRate;
    dropped += drop; const bad = drop > 0 && (rate <= 1 || (total - (was?.[0] || 0) - drop) / secs < 15); if (bad) lost += drop; frames.set(id, [total, lostN]);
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
  return { late: d.filter(x => x > lateAfter(med, cadence.slow)).length, maxMs: Math.round(sorted.at(-1) || 0), frameMs: Math.round(med * 10) / 10,
    ...(cadence.announced(now) ? { allege: true } : {}), dropped, lost, stuck: stuck.slice(0, 4), videos, vids, workMs: p90(hl.work.splice(0)), gpuMs: p90(gpuT.ms.splice(0)), heavy: heavy.slice(0, 4), heap: Math.round((performance.memory?.usedJSHeapSize || 0) / 1048576), hidden: document.visibilityState !== 'visible' };
}
function loop(ts) {
  requestAnimationFrame(loop);
  if (!cadence.due(Number.isFinite(ts) ? ts : performance.now())) return;         // l'écran garde l'image précédente
  // Heure de l'image donnée par le navigateur (calée sur le rafraîchissement de l'écran), pas l'heure où ce code tourne : sur le
  // HP, un PC occupé décalait l'appel de quelques ms et comptait « 15 saccades/s » à 60 i/s, image la plus lente 29 ms (rien de visible).
  const tnow = Number.isFinite(ts) ? ts : performance.now(); if (hl.last) hl.d.push(tnow - hl.last); hl.last = tnow;
  if (!state) return;
  const t0 = performance.now(); gpuBegin();
  try { draw(); witness.tick(eng.canvas, t0); } finally { gpuEnd(); hl.work.push(performance.now() - t0); }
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
let joue = false;                                         // cette sortie joue une vidéo : dit aux autres, qui s'allègent aussi (cadence.js)
if (cadence.risk) setInterval(() => {
  const videos = [...eng.sources].filter(([, e]) => e.src.v && !e.src.stream && !e.src.idle).map(([id, e]) => {
    const v = e.src.v, playing = !v.paused && !v.ended && !v.error;
    return { id, playing, frames: v.getVideoPlaybackQuality?.().totalVideoFrames || 0, starved: playing && !v.seeking && v.readyState < 3 && +bufferedAhead(v) >= 1 };
  });
  const now = videos.some(v => v.playing); if (now !== joue) { joue = now; bc.postMessage({ t: 'lecture', out: outId, joue }); }
  const why = cadence.watch(performance.now(), videos);
  if (!why) return;
  hl.d.length = 0; hl.last = 0;                                               // le changement de rythme n'est pas une saccade
  evq.push([Date.now(), `dessin ${cadence.slow ? 'allégé à 30 images/s' : 'de nouveau à chaque image'} (${why})`]);
}, 100);

setInterval(() => bc.postMessage({
  t: 'status', out: outId, w: Math.round(innerWidth * devicePixelRatio), h: Math.round(innerHeight * devicePixelRatio), health: healthSample(), ev: evq.splice(0), joue,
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
    rtc: relay.states(), sources: srcs, fps: eng.fps, size: innerWidth + 'x' + innerHeight, visible: document.visibilityState }) }).catch(() => {});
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
