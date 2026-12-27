/* global document, MutationObserver */
/* Le moteur graphique s'arrête en plein show (vu sur le HP et le Lenovo, 25/12 : erreur Windows 0x887A0007), sur l'APPLICATION EMPAQUETÉE.
 * La sortie et la régie doivent revenir seules, à la bonne image, sans que la page soit rechargée ni la fenêtre rouverte. */
import { test, expect, _electron as electron } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const FFMPEG = createRequire(import.meta.url)('ffmpeg-static');
function executable() {
  if (process.env.REGIE_LED_EXE) return process.env.REGIE_LED_EXE;
  if (process.platform === 'win32') return path.resolve('dist/win-unpacked/Regie LED.exe');
  const dir = fs.readdirSync('dist').find(d => /^mac/.test(d));
  if (!dir) throw new Error('Aucune application dans dist/ : lancer npm run package:dir');
  return path.resolve('dist', dir, 'Regie LED.app/Contents/MacOS/Regie LED');
}
let app, regie, out, root, errors;
test.beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-led-e2e-')); errors = [];
  const media = path.join(root, 'Régie LED', 'media'); fs.mkdirSync(media, { recursive: true });
  for (const c of ['red', 'lime', 'blue', 'yellow']) execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=${c}:size=640x360:rate=25`, '-t', '6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(media, c + '.mp4')]);
  app = await electron.launch({ executablePath: executable(), env: { ...process.env, REGIE_LED_PROFILE: path.join(root, 'profil'), REGIE_LED_DIR: path.join(root, 'Régie LED') }, timeout: 60_000 });
  regie = await app.firstWindow(); regie.on('pageerror', e => errors.push(e.message));
  await regie.addInitScript(() => { try { globalThis.localStorage.setItem('regieLed.prep', '0'); } catch { /* about:blank */ } });
  await regie.waitForFunction(() => globalThis.localStorage.getItem('regieLed.prep') !== null, null, { timeout: 30_000 });
  await regie.evaluate(async () => {
    const M = await import('/js/model.js'), s = M.defaultShow(); s.comp = { w: 640, h: 360 }; s.output = { w: 640, h: 360 }; s.clips = {}; s.cells = {}; s.cols = 2;
    s.slices = [0, 320].map((x, i) => { const z = M.newSlice(s, 'Z' + i); z.src = { x, y: 0, w: 320, h: 360, rot: 0 }; return z; });
    s.layers = s.slices.map((z, i) => ({ ...M.newLayer('C' + i), fade: 0.2, zone: z.id }));
    const pairs = [['red', 'blue'], ['lime', 'yellow']];
    s.layers.forEach((l, i) => { s.cells[l.id] = pairs[i].map(n => { const c = M.newClip('video', { name: n, src: `/media/${n}.mp4`, fit: 'stretch' }); s.clips[c.id] = c; return c.id; }); });
    Object.assign(s.scenes[0], { layers: s.layers, cells: s.cells, cols: 2 }); s.scenes.length = 1; s.sceneId = s.scenes[0].id;
    await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(M.normalizeShow(s)) }); globalThis.localStorage.clear();
  });
  await regie.reload(); await expect(regie.locator('#grid .cell[data-clip]').first()).toBeVisible();
  [out] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.locator('#open-out').click()]);
  out.on('pageerror', e => errors.push('sortie : ' + e.message)); await out.waitForFunction(() => globalThis.__eng?.show);
});
test.afterEach(async () => {
  await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {});
  await app?.close().catch(() => {});
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});
const column = n => regie.locator(`#grid .g-col[data-col="${n}"]`).click();
/** Couleurs du mur, moitié gauche et moitié droite ; « perdu » pendant l'arrêt. */
const mur = () => out.evaluate(() => { const e = globalThis.__eng, gl = e.gl, d = new Uint8Array(4); if (e.lost || !e.compT) return 'perdu'; e.frame(); gl.bindFramebuffer(gl.FRAMEBUFFER, e.compT.fbo); const r = [0.25, 0.75].map(x => { gl.readPixels(Math.round(e.cw * x), e.ch >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, d); return [...d.slice(0, 3)].map(v => (v > 128 ? 1 : 0)).join(''); }); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return r.join(' '); });
/** Ce que montre vraiment la fenêtre (le canvas affiché, pas l'image interne) : un mur peut être juste à l'intérieur et noir à l'écran (Lenovo, 25/12). */
const ecran = () => out.evaluate(() => new Promise(ok => globalThis.requestAnimationFrame(() => { const c = globalThis.__eng.canvas, x = new globalThis.OffscreenCanvas(1, 1).getContext('2d'), k = Math.min(c.width / 640, c.height / 360), w = 640 * k, h = 360 * k; ok([0.25, 0.75].map(u => { x.drawImage(c, (c.width - w) / 2 + u * w, (c.height - h) / 2 + h / 2, 1, 1, 0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3).map(v => (v > 128 ? 1 : 0)).join(''); }).join(' ')); })));
const avance = () => out.evaluate(async () => { const v = [...globalThis.__eng.sources.values()].map(e => e.src.v).filter(v => v && !v.paused), a = v.map(x => x.getVideoPlaybackQuality().totalVideoFrames); await new Promise(r => setTimeout(r, 700)); return v.length + ':' + v.filter((x, i) => x.getVideoPlaybackQuality().totalVideoFrames > a[i]).length; });
const tuer = () => app.evaluate(({ app }) => { process.kill(app.getAppMetrics().find(m => m.type === 'GPU').pid); });
const reconstruit = n => expect.poll(() => out.evaluate(() => (globalThis.__eng.lost ? -1 : globalThis.__eng.rebuilt || 0)), { timeout: 20_000 }).toBeGreaterThanOrEqual(n);

test('deux arrêts du moteur graphique à 8 s d’écart : la régie ne se recharge pas pour rien', async () => {
  // La régie se recharge si la carte n'est pas rendue en 8 s. Le délai du premier arrêt, déjà réparé, tombait pendant le deuxième.
  await regie.addInitScript(() => { const P = globalThis.HTMLCanvasElement.prototype, g = P.getContext; P.getContext = function (type, ...a) { const c = g.call(this, type, ...a); if (type === 'webgl2') globalThis.__gl ||= c; return c; }; });
  await regie.reload(); await expect(regie.locator('#grid .cell[data-clip]').first()).toBeVisible(); await regie.waitForFunction(() => globalThis.__gl);
  await regie.evaluate(() => { globalThis.__marque = 1; });
  await column(0); await expect.poll(mur, { timeout: 20_000 }).toBe('100 010');
  // Arrêt simulé sur la page (WEBGL_lose_context) : instants exacts, quelle que soit la vitesse de l'ordinateur.
  const etat = await regie.evaluate(async () => {
    const gl = globalThis.__gl, x = gl.getExtension('WEBGL_lose_context'), pause = ms => new Promise(r => setTimeout(r, ms));
    x.loseContext(); await pause(500); x.restoreContext(); await pause(7000); x.loseContext(); await pause(1500); const perdu = gl.isContextLost(); x.restoreContext(); await pause(1500); return perdu;
  }).catch(e => e.message);
  expect(etat, 'encore arrêté au moment où le premier délai se termine').toBe(true);
  expect(await regie.evaluate(() => globalThis.__marque), 'régie non rechargée').toBe(1);
  expect(errors).toEqual([]);
});

test('moteur graphique arrêté quatre fois : le mur revient seul, sans recharger ni rouvrir @critical', async () => {
  test.setTimeout(120_000);
  for (const w of [regie, out]) await w.evaluate(() => { globalThis.__marque = 1; });
  await column(0); await expect.poll(mur, { timeout: 20_000 }).toBe('100 010'); await expect.poll(ecran, { timeout: 5_000 }).toBe('100 010');
  for (let i = 1; i <= 4; i++) {                                   // au-delà de trois, Chromium abandonnait la carte graphique
    await tuer(); await reconstruit(i);
    await expect.poll(mur, { timeout: 20_000 }).toBe(i % 2 ? '100 010' : '001 110');
    await expect.poll(ecran, { timeout: 10_000 }).toBe(i % 2 ? '100 010' : '001 110');
    await expect.poll(avance, { timeout: 20_000 }).toBe('2:2');
    if (i < 4) { await column(i % 2); await expect.poll(mur, { timeout: 20_000 }).toBe(i % 2 ? '001 110' : '100 010'); }
  }
  for (const w of [regie, out]) expect(await w.evaluate(() => globalThis.__marque), 'page non rechargée').toBe(1);
  expect(await out.evaluate(() => document.querySelectorAll('#relief').length), 'image de secours retirée').toBe(0);
  expect(await out.evaluate(() => globalThis.__eng.gl.getError()), 'aucune erreur graphique').toBe(0);
  expect(errors).toEqual([]);
});

test('arrêt pendant un « Noir » : aucune image ne réapparaît, puis tout revient', async () => {
  await column(0); await expect.poll(mur, { timeout: 20_000 }).toBe('100 010'); await out.waitForTimeout(2600);          // une photo de secours existe
  await out.evaluate(() => { const e = globalThis.__eng; new MutationObserver(m => { for (const x of m) for (const n of x.addedNodes) if (n.id === 'relief') globalThis.__vue = 1; }).observe(document.body, { childList: true }); void e; });
  await regie.evaluate(() => document.querySelector('#blackout, [data-act="blackout"]').click());
  await expect.poll(() => out.evaluate(() => globalThis.__eng.master), { timeout: 10_000 }).toBe(0);
  await tuer(); await reconstruit(1); await out.waitForTimeout(1500);
  expect(await out.evaluate(() => [globalThis.__vue || 0, Math.round(globalThis.__eng.master)]), 'ni photo ni image pendant le noir').toEqual([0, 0]);
  await regie.evaluate(() => document.querySelector('#blackout, [data-act="blackout"]').click());
  await expect.poll(() => out.evaluate(() => globalThis.__eng.master), { timeout: 10_000 }).toBe(1); expect(await mur()).toBe('100 010');
  expect(errors).toEqual([]);
});

test('l’image de secours couvre l’arrêt ET la réouverture des vidéos', async () => {
  await column(0); await expect.poll(mur, { timeout: 20_000 }).toBe('100 010'); await out.waitForTimeout(3000);
  await out.evaluate(() => {
    globalThis.__vue = 0; globalThis.__retiree = null;
    new MutationObserver(m => { for (const x of m) {
      for (const n of x.addedNodes) if (n.id === 'relief') { const k = Math.min(n.width / 640, n.height / 360), g = n.getContext('2d'); globalThis.__vue = [0.25, 0.75].map(u => [...g.getImageData(Math.floor((n.width - 640 * k) / 2 + u * 640 * k), n.height >> 1, 1, 1).data].slice(0, 3).map(v => (v > 128 ? 1 : 0)).join('')).join(' '); }
      for (const n of x.removedNodes) if (n.id === 'relief') { const e = globalThis.__eng, S = [...e.sources.values()]; globalThis.__retiree = { perdu: !!e.lost, pretes: S.filter(s => s.src.ready).length }; }
    } }).observe(document.body, { childList: true });
  });
  await tuer(); await reconstruit(1);
  await expect.poll(() => out.evaluate(() => globalThis.__vue)).toBe('100 010');                       // la photo montre bien le mur, pas du noir
  await expect.poll(() => out.evaluate(() => globalThis.__retiree), { timeout: 15_000 }).toEqual({ perdu: false, pretes: 2 });      // retirée seulement quand les deux vidéos ont leur image
  await out.waitForTimeout(3000); await out.evaluate(() => { globalThis.__vue = 0; }); await tuer(); await reconstruit(2);
  await expect.poll(() => out.evaluate(() => globalThis.__vue), 'deuxième arrêt : photo reprise entre-temps').toBe('100 010');
});

test('rafale sur plusieurs sorties : courte pause du dessin, le mur montre bien la colonne, et « Noir » n’attend pas', async () => {
  await column(0); await expect.poll(mur, { timeout: 20_000 }).toBe('100 010');
  // Une deuxième sortie est imitée : seuls ses messages comptent. Sur Mac la protection est inactive, on l'allume pour l'essai.
  await out.evaluate(() => { const e = globalThis.__eng; e.gated = true; const f = e.frame.bind(e); globalThis.__dessins = []; e.frame = (...a) => { globalThis.__dessins.push(performance.now()); return f(...a); }; });
  const rafale = () => regie.evaluate(async () => { const bc = globalThis.__bcEssai ||= new BroadcastChannel('regie-led'); for (let i = 0; i < 4; i++) { bc.postMessage({ t: 'ouvre', out: 'imitee', n: 12 }); await new Promise(r => setTimeout(r, 400)); } });
  const trou = () => out.evaluate(() => { const d = [...globalThis.__dessins, performance.now()]; globalThis.__dessins = []; return Math.round(Math.max(...d.slice(1).map((x, i) => x - d[i]))); });
  await rafale(); await column(1); await out.waitForTimeout(1500); expect(await trou(), 'pause de 0,6 s').toBeGreaterThan(520); await expect.poll(mur, { timeout: 5000 }).toBe('001 110');
  await out.waitForTimeout(4000); await trou();
  await rafale();                                               // la dernière annonce vient de lancer une pause : « Noir » tombe dedans
  await out.evaluate(() => { const bc = new BroadcastChannel('regie-led'), D = globalThis.__dessins; globalThis.__noir = new Promise(ok => { bc.onmessage = m => { if (m.data.t !== 'state' || !m.data.live?.blackout) return; const t = performance.now(), n = D.length, i = setInterval(() => { if (D.length > n) { clearInterval(i); ok(performance.now() - t); } }, 5); }; }); });
  await regie.evaluate(() => { globalThis.__bcEssai.postMessage({ t: 'ouvre', out: 'imitee', n: 12 }); });
  await out.waitForTimeout(150); const avant = await out.evaluate(() => globalThis.__dessins.length); await out.waitForTimeout(80); expect(await out.evaluate(() => globalThis.__dessins.length), 'pause en cours').toBe(avant);
  await regie.evaluate(() => document.querySelector('#blackout, [data-act="blackout"]').click());
  expect(await out.evaluate(() => globalThis.__noir), 'noir appliqué sans attendre').toBeLessThan(200);
  expect(errors).toEqual([]);
});

test('deux sorties : une vidéo en retard sur la principale est recalée, la principale ne bouge pas', async () => {
  const [salle] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.evaluate(() => { globalThis.open('output.html?out=salle'); })]);
  await salle.waitForFunction(() => globalThis.__eng?.show); await column(0);
  const pos = w => w.evaluate(() => { const v = [...globalThis.__eng.sources.values()].find(e => e.src.clip.name === 'red')?.src.v; return v && !v.paused && v.readyState >= 3 ? v.currentTime - Date.now() / 1000 : null; });
  const ecart = async () => { const a = await pos(out), b = await pos(salle); if (a === null || b === null) return 9; const d = (((a - b) % 6) + 6) % 6; return Math.min(d, 6 - d); };
  await expect.poll(ecart, { timeout: 20_000 }).toBeLessThan(0.3); await out.waitForTimeout(1500);
  await out.evaluate(() => { const v = [...globalThis.__eng.sources.values()].find(e => e.src.clip.name === 'red').src.v; globalThis.__sauts = 0; v.addEventListener('seeking', () => { if (v.currentTime > 0.3) globalThis.__sauts++; }); });
  await salle.evaluate(() => { const v = [...globalThis.__eng.sources.values()].find(e => e.src.clip.name === 'red').src.v; v.currentTime = (v.currentTime + 4) % 6; });      // 2 s de retard
  expect(await ecart()).toBeGreaterThan(1.5);
  await expect.poll(ecart, { timeout: 8000 }).toBeLessThan(0.25);
  expect(await out.evaluate(() => globalThis.__sauts), 'la principale ne bouge jamais').toBe(0); expect(errors).toEqual([]);
});

test('très forte surcharge, colonnes cliquées sans arrêt : le mur continue d’en montrer, entières, les mêmes sur les deux sorties, et la dernière gagne', async () => {
  const [salle] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.evaluate(() => { globalThis.open('output.html?out=salle'); })]);
  await salle.waitForFunction(() => globalThis.__eng?.show); await column(0); await out.waitForTimeout(2500);
  for (const w of [out, salle]) await w.evaluate(() => {      // sur Mac la protection est inactive : on l'allume, avec une attente plus courte
    const e = globalThis.__eng; e.gated = true; Object.defineProperty(e.gate, 'heavy', { get: () => true, set() {} }); e.gate.heavyGap = 1500; e.gate.sharedAt = Date.now(); globalThis.__vues = []; globalThis.__melange = 0;
    setInterval(() => { const L = e.layers().map(l => e.rt[l.id]).filter(r => r?.cur); if (!L.every(r => r.started)) return; const t = L.map(r => r.cur.t0); if (new Set(t).size > 1) globalThis.__melange++; else if (globalThis.__vues.at(-1) !== t[0]) globalThis.__vues.push(t[0]); }, 20);
  });
  const debut = await regie.evaluate(() => Date.now());      // la colonne d'avant les clics ne compte pas : selon l'ordinateur, une seule des deux sorties l'avait notée
  for (let i = 1; i <= 40; i++) { await regie.evaluate(c => document.querySelector(`#grid .g-col[data-col="${c}"]`).click(), i % 2); await regie.waitForTimeout(250); }
  await expect.poll(mur, { timeout: 8000 }).toBe('100 010'); await out.waitForTimeout(500);
  const [a, b] = await Promise.all([out, salle].map(w => w.evaluate(d => [globalThis.__vues.filter(t => t >= d), globalThis.__melange], debut)));
  expect(a[0].length, 'colonnes montrées').toBeGreaterThanOrEqual(5); expect(b[0]).toEqual(a[0]); expect([a[1], b[1]]).toEqual([0, 0]); expect(errors).toEqual([]);
});
