/* Relance d'une vidéo figée (js/sources.js, watchdog), avec un faux élément <video>. */
import test from 'node:test'; import assert from 'node:assert/strict';
class Video {
  constructor() { this.l = {}; this.paused = true; this.readyState = 2; this.duration = 100; this.videoWidth = 1920; this.videoHeight = 1080; this.t = 0; this.seeks = []; this.buffered = { length: 1, start: () => 0, end: () => 100 }; }
  get currentTime() { return this.t; } set currentTime(x) { this.seeks.push(+x.toFixed(2)); this.t = x; }
  addEventListener(k, f) { (this.l[k] ||= []).push(f); } play() { this.paused = false; return Promise.resolve(); } pause() { this.paused = true; } load() {} removeAttribute() {}
}
globalThis.document = { createElement: () => new Video() };
const { createSource } = await import('../js/sources.js'), { Ouvertures } = await import('../js/ouvertures.js');
const gl = new Proxy({}, { get: () => () => null }), clip = o => ({ id: 'c', type: 'video', src: '/a.mp4', volume: 0, hold: false, speed: 1, ...o });
let now = 0; const vraie = performance.now.bind(performance); performance.now = () => now;
test.after(() => { performance.now = vraie; });
/** Joue 1 s de film depuis `t`, puis se fige `ms`. Rend [positions demandées par la relance, nombre de relances signalées]. */
const figer = (ms, { t = 7, gated = true, partie = true, ...o } = {}) => {
  let n = 0; const e = { role: 'output', gl, gate: new Ouvertures(), newTex: () => ({}), live: {}, reprise: { size: 0 }, fps: 60, quickNudge: gated, onNudge: () => n++ }, w = console.warn; console.warn = () => {};
  const s = createSource(e, clip(o)); s.start(Date.now()); s.v.t = t; s.v.seeks.length = 0; now += 100;
  for (let i = 0; i < 10; i++) { if (partie) s.v.t += 0.016; now += 16; s.watchdog(s.v); }
  const fin = now + ms; while (now < fin) { now += 50; s.watchdog(s.v); }
  console.warn = w; return [s.v.seeks, n, s.v];
};
test('vidéo figée sous Windows : relancée en 0,7 s, en rattrapant seulement le temps de l’arrêt', () => {
  const [p, n] = figer(800); assert.equal(n, 1); assert.equal(p.length, 1); assert.ok(p[0] > 7.8 && p[0] < 8.05, String(p));
  const [q] = figer(800, { speed: 0.5 }); assert.ok(q[0] > 7.4 && q[0] < 7.65, String(q));                     // vitesse changée : jamais un saut ailleurs dans le film
});
test('près de la fin : la boucle repart au début, un clip tenu reste sur sa dernière image', () => {
  assert.ok(figer(800, { t: 99.5, end: 'loop' })[0][0] < 1); assert.equal(figer(800, { t: 99.5, end: 'hold' })[0][0], 99.95);
});
test('démarrage lent, ou Mac : pas de relance rapide, et jamais signalé comme puce saturée', () => {
  assert.deepEqual(figer(2000, { partie: false }).slice(0, 2), [[], 0]); assert.deepEqual(figer(2000, { gated: false }).slice(0, 2), [[], 0]);
  assert.equal(figer(2700, { partie: false })[0].length, 1);
});
