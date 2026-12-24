/* Vidéos cachées, sur l'APPLICATION EMPAQUETÉE : scène du HP (18/12), quatre zones côte à côte devant deux vidéos plein écran. Celles de
 * derrière ne sont plus décodées, le mur ne change pas, et elles reviennent calées dès qu'une zone s'arrête. */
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
const COLS = ['red', 'lime', 'blue', 'yellow', 'magenta', 'cyan'];
test.beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-led-e2e-')); errors = [];
  const media = path.join(root, 'Régie LED', 'media'); fs.mkdirSync(media, { recursive: true });
  // 0 à 5 : une couleur unie par calque ; « son » : la même que 0 avec une piste son.
  const make = (n, c, extra) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=${c}:size=640x360:rate=25`, ...(extra ? ['-f', 'lavfi', '-i', 'sine=frequency=440'] : []), '-t', '8', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', ...(extra ? ['-c:a', 'aac'] : []), path.join(media, n + '.mp4')]);
  COLS.forEach((c, i) => make('v' + i, c)); make('son', 'red', true);
  app = await electron.launch({ executablePath: executable(), env: { ...process.env, REGIE_LED_PROFILE: path.join(root, 'profil'), REGIE_LED_DIR: path.join(root, 'Régie LED') }, timeout: 60_000 });
  regie = await app.firstWindow(); regie.on('pageerror', e => errors.push(e.message));
  await regie.addInitScript(() => { try { globalThis.localStorage.setItem('regieLed.prep', '0'); } catch { /* about:blank */ } });
  await expect(regie.locator('#grid')).toBeVisible({ timeout: 20_000 });
});
test.afterEach(async () => {
  await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {});
  await app?.close().catch(() => {});
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});
/** Colonne 1 : les six vidéos ; colonne 2 : les mêmes, décalées (changement de scène) ; colonne 3 : calque du fond seul. */
const start = async (back = 'v0', salle = false) => {
  await regie.evaluate(async ([back, salle]) => {
    const M = await import('/js/model.js'), s = M.defaultShow(); s.comp = { w: 1026, h: 641 }; s.output = { w: 1280, h: 720 }; s.clips = {}; s.cells = {}; s.cols = 3;
    s.slices = [0, 256, 513, 770].map((x, i) => { const z = M.newSlice(s, 'Z' + i); z.src = { x, y: 0, w: 256, h: 641, rot: 0 }; return z; });
    s.layers = Array.from({ length: 6 }, (_, i) => ({ ...M.newLayer('C' + i), fade: 0.3, ...(i > 1 ? { zone: s.slices[i - 2].id } : {}) }));
    s.layers.forEach((l, i) => { s.cells[l.id] = [i, (i + 1) % 6, i ? null : 0].map(v => { if (v == null) return null; const src = v ? 'v' + v : back, c = M.newClip('video', { name: src, src: `/media/${src}.mp4`, fit: 'cover' }); s.clips[c.id] = c; return c.id; }); });
    Object.assign(s.scenes[0], { layers: s.layers, cells: s.cells, cols: 3 }); s.scenes.length = 1; s.sceneId = s.scenes[0].id;
    if (salle) { s.outputs.push({ ...M.newOutput(s, 'Salle'), id: 'salle', mode: 'comp' }); s.clips[s.cells[s.layers[1].id][0]].retour = true; }
    await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(M.normalizeShow(s)) }); globalThis.localStorage.clear();
  }, [back, salle]);
  await regie.reload(); await expect(regie.locator('#grid .cell[data-clip]').first()).toBeVisible();
  [out] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.locator('#open-out').click()]);
  out.on('pageerror', e => errors.push('sortie : ' + e.message)); await out.waitForFunction(() => globalThis.__eng?.show);
};
const column = n => regie.locator(`#grid .g-col[data-col="${n}"]`).click();
/** Un caractère par calque, du fond au premier plan : J joue, c cachée (arrêtée), - rien, ? autre. */
const etat = () => out.evaluate(() => { const e = globalThis.__eng; return e.layers().map(l => { const r = e.rt[l.id], s = r?.cur && e.sources.get(r.cur.sid)?.src; return !r?.cur ? '-' : !s?.ready || !r.started || r.prev ? '?' : s.stilled && s.v.paused ? 'c' : !s.v.paused ? 'J' : '?'; }).join(''); });
/** Couleur au milieu de chacune des quatre bandes du mur. */
const mur = () => out.evaluate(() => { const e = globalThis.__eng, gl = e.gl, d = new Uint8Array(4); e.frame(); gl.bindFramebuffer(gl.FRAMEBUFFER, e.compT.fbo); const r = [0.12, 0.37, 0.62, 0.87].map(x => { gl.readPixels(Math.round(e.cw * x), e.ch >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, d); return [...d.slice(0, 3)].map(v => (v > 128 ? 1 : 0)).join(''); }); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return r.join(' '); });
const until = (f, v) => expect.poll(f, { timeout: 20_000 }).toBe(v);
/** Après un changement de colonne : la nouvelle image arrive, PUIS les lectures sont les bonnes, et l'image est toujours la bonne. Attendre
 *  seulement les lectures ne suffit pas : l'ancienne colonne a le même état, et le mur était lu avant d'avoir changé (HP, 24/12). */
const arrive = async (image, lectures) => { await until(mur, image); await until(etat, lectures); expect(await mur()).toBe(image); };

test('six vidéos dont deux derrière quatre zones : quatre lectures, même mur, retour calé @critical', async () => {
  await start(); await column(0);
  await until(etat, 'ccJJJJ'); expect(await mur()).toBe('001 110 101 011');
  await out.waitForTimeout(3500); expect(await etat()).toBe('ccJJJJ');                         // la surveillance de la sortie ne les relance pas
  await column(1); await arrive('110 101 011 100', 'ccJJJJ');
  for (const c of [0, 1, 0, 1, 0]) { await column(c); await out.waitForTimeout(250); }          // changements rapides, comme à 20h29
  await arrive('001 110 101 011', 'ccJJJJ');
  // Une zone s'arrête : les vidéos de derrière repartent, au bon endroit (calées sur leur lancement).
  await out.evaluate(() => { const e = globalThis.__eng, l = e.layers()[2]; const L = { ...e.live, layers: { ...e.live.layers, [l.id]: { clipId: null, t0: Date.now() } } }; e.setState(e.show, L); });
  await until(etat, 'cJ-JJJ'); await until(() => mur(), '010 110 101 011');
  await out.waitForTimeout(600);
  const ecart = await out.evaluate(() => { const e = globalThis.__eng, s = e.sources.get(e.rt[e.layers()[1].id].cur.sid).src, d = s.v.duration, t = ((Date.now() - s.t0) / 1000) % d, x = Math.abs(t - s.v.currentTime); return Math.min(x, d - x); });
  expect(ecart).toBeLessThan(0.6);
  await column(2); await until(() => mur(), '100 100 100 100');
  expect(errors).toEqual([]);
});

test('sortie passée en « Retour » pendant que sa vidéo R est cachée : elle repart, elle ne reste pas figée', async () => {
  await start('v0', true); await column(0); await until(etat, 'ccJJJJ');
  const [salle] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.evaluate(() => { globalThis.open('output.html?out=salle'); })]);
  salle.on('pageerror', e => errors.push('salle : ' + e.message)); await salle.waitForFunction(() => globalThis.__eng?.show);
  const lit = () => salle.evaluate(() => { const e = globalThis.__eng, s = e.sources.get(e.rt[e.layers()[1].id]?.cur?.sid)?.src; return !s?.ready ? '?' : s.v.paused ? 'arrêtée' : 'joue'; });
  await until(lit, 'arrêtée');
  await regie.locator('[data-tab="outputs"]').first().click();
  await regie.locator('select:has(option[value="retour"])').last().selectOption('retour');
  await salle.waitForFunction(() => globalThis.__eng.only?.retour); await until(lit, 'joue');
  const t = () => salle.evaluate(() => { const e = globalThis.__eng; return e.sources.get(e.rt[e.layers()[1].id].cur.sid).src.v.currentTime; });
  const t0 = await t(); await salle.waitForTimeout(500); expect(await t()).not.toBe(t0);
  expect(errors).toEqual([]);
});

test('vidéo cachée mais qui s’entend : elle continue ; muette, elle s’arrête', async () => {
  await start('son'); await column(0);
  await until(etat, 'JcJJJJ'); await out.waitForTimeout(2500); expect(await etat()).toBe('JcJJJJ');
  await out.evaluate(() => { const e = globalThis.__eng; e.setState(e.show, { ...e.live, mute: true }); });
  await until(etat, 'ccJJJJ');
  await out.evaluate(() => { const e = globalThis.__eng; e.setState(e.show, { ...e.live, mute: false }); });
  await until(etat, 'JcJJJJ');
  // Muet, pause, son rétabli (la vidéo se découvre alors qu'elle est en pause), reprise : le son doit revenir.
  const pose = x => out.evaluate(x => { const e = globalThis.__eng, l = e.layers()[0], L = e.live.layers[l.id]; e.setState(e.show, { ...e.live, mute: x.mute, layers: { ...e.live.layers, [l.id]: { ...L, pausedAt: x.pause ? Date.now() : 0 } } }); }, x);
  await pose({ mute: true }); await until(etat, 'ccJJJJ'); await pose({ mute: true, pause: true }); await out.waitForTimeout(300);
  await pose({ mute: false, pause: true }); await out.waitForTimeout(500); await pose({ mute: false });
  await until(etat, 'JcJJJJ'); await until(() => out.evaluate(() => { const e = globalThis.__eng, s = e.sources.get(e.rt[e.layers()[0].id].cur.sid).src; return [s.v.muted, !!s.blocked, !!e.audioBlocked].join(); }), 'false,false,false');
  expect(errors).toEqual([]);
});

test('zone transparente, réduite, tournée ou avec un effet : ce qui est derrière continue de jouer', async () => {
  await start(); await column(0); await until(etat, 'ccJJJJ');
  const essai = f => out.evaluate(f => { const e = globalThis.__eng, show = structuredClone(globalThis.__base ||= structuredClone(e.show)), ls = show.scenes.find(s => s.id === e.live.sceneId)?.layers || show.layers, l = ls[3], c = show.clips[e.rt[l.id].cur.clipId], z = show.slices.find(z => z.id === l.zone); new Function('l', 'c', 'z', f)(l, c, z); show.layers = ls; e.setState(show, e.live); }, f);
  for (const f of ['l.opacity = 0.9', 'c.scale = 0.8', 'c.x = 0.5; c.scale = 1; c.fit = "stretch"', 'z.src.rot = 10', 'z.shape = "cercle"', 'l.fx.rgb = 0.5', 'l.blend = "add"', 'z.src.w = 200', 'c.rot = 5']) {
    await essai(f); await until(etat, 'cJJJJJ'); await essai(''); await until(etat, 'ccJJJJ');
  }
  expect(errors).toEqual([]);
});
