/* Fichier que cet ordinateur ne sait pas lire (ici ProRes ; H.265 sur un PC sans décodeur), sur l'APPLICATION EMPAQUETÉE :
 * jamais de noir silencieux. L'image précédente reste, l'opérateur est prévenu, une copie lisible est fabriquée et prend le relais. */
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
test('vidéo illisible : image précédente gardée, alerte claire, puis copie lisible @critical', async () => {
  test.setTimeout(120_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-led-e2e-')), media = path.join(root, 'Régie LED', 'media'); fs.mkdirSync(media, { recursive: true });
  const make = (f, c, a) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=${c}:size=640x360:rate=25`, '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '4', ...a, path.join(media, f)]);
  make('bon.mp4', 'red', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']); make('avec-son.mov', 'blue', ['-c:v', 'prores_ks', '-c:a', 'aac']); make('muet.mov', 'lime', ['-c:v', 'prores_ks', '-an']);
  const app = await electron.launch({ executablePath: executable(), env: { ...process.env, REGIE_LED_PROFILE: path.join(root, 'profil'), REGIE_LED_DIR: path.join(root, 'Régie LED') }, timeout: 60_000 });
  try {
    const regie = await app.firstWindow(), errors = []; regie.on('pageerror', e => errors.push(e.message));
    await regie.addInitScript(() => { try { globalThis.localStorage.setItem('regieLed.prep', '0'); } catch { /* about:blank */ } });
    await regie.waitForFunction(() => globalThis.localStorage.getItem('regieLed.prep') !== null, null, { timeout: 30_000 });
    await regie.evaluate(async () => {
      await fetch('/api/optimise', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pause: true }) });
      const M = await import('/js/model.js'), s = M.defaultShow(); s.comp = { w: 640, h: 360 }; s.output = { w: 640, h: 360 }; s.clips = {}; s.cells = {}; s.cols = 3;
      s.layers = [{ ...M.newLayer('C0'), fade: 0.2 }]; s.files = ['bon.mp4', 'avec-son.mov', 'muet.mov'];
      s.cells[s.layers[0].id] = s.files.map(n => { const c = M.newClip('video', { name: n, src: `/media/${n}`, fit: 'stretch' }); s.clips[c.id] = c; return c.id; });
      Object.assign(s.scenes[0], { layers: s.layers, cells: s.cells, cols: 3 }); s.scenes.length = 1; s.sceneId = s.scenes[0].id;
      await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(M.normalizeShow(s)) }); globalThis.localStorage.clear();
    });
    await regie.reload(); await expect(regie.locator('#grid .cell[data-clip]').first()).toBeVisible();
    const [out] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.locator('#open-out').click()]);
    await out.waitForFunction(() => globalThis.__eng?.show);
    const column = n => regie.locator(`#grid .g-col[data-col="${n}"]`).click();
    const mur = () => out.evaluate(() => { const e = globalThis.__eng, gl = e.gl, d = new Uint8Array(4); e.frame(); gl.bindFramebuffer(gl.FRAMEBUFFER, e.compT.fbo); gl.readPixels(e.cw >> 1, e.ch >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, d); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return [...d.slice(0, 3)].map(v => (v > 128 ? 1 : 0)).join(''); });
    await column(0); await expect.poll(mur, { timeout: 20_000 }).toBe('100');
    for (const c of [1, 2]) {
      await column(c); await out.waitForTimeout(5000);
      expect(await mur(), 'l’image précédente reste sur le mur').toBe('100');
      await expect(regie.locator('#toast')).toContainText(/illisible sur cet ordinateur|ne lit pas ce format/, { timeout: 8000 });
    }
    // Sortie fermée : les copies se fabriquent toutes seules ; rouverte, le clip demandé s'affiche.
    await out.close();
    await expect.poll(() => regie.evaluate(() => fetch('/api/optimise').then(r => r.json()).then(s => ['avec-son.mov', 'muet.mov'].filter(n => s.files[n]?.url).length)), { timeout: 60_000, intervals: [1000] }).toBe(2);
    const [out2] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.locator('#open-out').click()]);
    await out2.waitForFunction(() => globalThis.__eng?.show);
    const mur2 = () => out2.evaluate(() => { const e = globalThis.__eng, gl = e.gl, d = new Uint8Array(4); if (!e.compT) return ''; e.frame(); gl.bindFramebuffer(gl.FRAMEBUFFER, e.compT.fbo); gl.readPixels(e.cw >> 1, e.ch >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, d); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return [...d.slice(0, 3)].map(v => (v > 128 ? 1 : 0)).join(''); });
    await expect.poll(mur2, { timeout: 30_000 }).toBe('010'); await column(1); await expect.poll(mur2, { timeout: 20_000 }).toBe('001');
    expect(errors).toEqual([]);
  } finally {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {}); await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
});
