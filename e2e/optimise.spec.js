/* Vidéos allégées, de bout en bout sur l'APPLICATION EMPAQUETÉE (Mac et Windows) : le convertisseur livré dans l'application
 * (Resources/ffmpeg) fabrique la copie d'une vidéo 4K importée, la médiathèque l'annonce, la sortie la lit, et rien ne se
 * convertit pendant que la sortie est ouverte. Dossiers temporaires (REGIE_LED_PROFILE / REGIE_LED_DIR) : vraies données intactes. */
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

let app, regie, root, pageErrors;
test.beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-led-e2e-'));
  pageErrors = [];
  app = await electron.launch({ executablePath: executable(), env: { ...process.env, REGIE_LED_PROFILE: path.join(root, 'profil'), REGIE_LED_DIR: path.join(root, 'Régie LED') }, timeout: 60_000 });
  regie = await app.firstWindow();
  regie.on('pageerror', e => pageErrors.push(e.message));
  await regie.waitForLoadState('domcontentloaded');
});
test.afterEach(async () => {
  await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {});
  await app?.close().catch(() => {});
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

const status = () => regie.evaluate(() => fetch('/api/optimise').then(r => r.json()));

test('vidéo 4K importée : copie 1080p fabriquée, annoncée, lue par la sortie ; pause pendant le show @critical', async () => {
  test.setTimeout(180_000);
  await expect(regie.locator('#grid')).toBeVisible({ timeout: 20_000 });
  expect((await status()).available, 'le convertisseur est livré dans l’application').toBe(true);

  // Vidéo d'essai 4K (mire, 2 s) envoyée comme un import depuis la médiathèque.
  const file = path.join(root, 'boucle-4k.mp4');
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=3840x2160:rate=30', '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
  const b64 = fs.readFileSync(file).toString('base64');
  const up = await regie.evaluate(async b => {
    const bytes = Uint8Array.from(atob(b), c => c.charCodeAt(0));
    return fetch('/api/media?name=' + encodeURIComponent('Boucle 4K.mp4'), { method: 'POST', body: bytes }).then(r => r.json());
  }, b64);
  expect(up.name).toBe('Boucle 4K.mp4');
  await regie.evaluate(() => globalThis.document.querySelector('[data-act="refresh"]')?.click());

  // La copie est prête : 1920×1080 (composition d'un show neuf), et la médiathèque l'annonce.
  await expect.poll(async () => { const f = (await status()).files['Boucle 4K.mp4']; return f?.url && !f.job ? `${f.w}x${f.h}` : f?.job || 'rien'; }, { timeout: 120_000 }).toBe('1920x1080');
  await expect(regie.locator('[data-optb="Boucle 4K.mp4"]')).toContainText('allégée', { timeout: 10_000 });

  // Ouvrir la sortie : les conversions passent en pause (show en cours).
  const [out] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.locator('#open-out').click()]);
  await out.waitForLoadState('domcontentloaded');
  const outErrors = []; out.on('pageerror', e => outErrors.push(e.message));
  await expect.poll(async () => (await status()).paused, { timeout: 15_000 }).toBe(true);

  // Un clip de cette vidéo envoyé à la sortie (même message que la régie, avec la liste des copies qu'elle tient à jour) :
  // la sortie doit lire la copie (1080 de haut), pas l'original 4K.
  await expect.poll(() => regie.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('regieLed.state') || '{}').opt || {}).length), { timeout: 10_000 }).toBe(1);
  await regie.evaluate(() => {
    const st = JSON.parse(localStorage.getItem('regieLed.state')), id = 'essai4k', layer = st.show.layers[0].id;
    st.show.clips[id] = { id, type: 'video', name: 'Boucle 4K', src: '/media/' + encodeURIComponent('Boucle 4K.mp4'), fit: 'cover', scale: 1, x: 0, y: 0, rot: 0, zone: '', cropL: 0, cropR: 0, cropT: 0, cropB: 0, end: 'loop', speed: 1, volume: 0, start: 0, stop: 0, hold: false };
    st.live.layers = { ...st.live.layers, [layer]: { clipId: id, t0: Date.now(), fade: 0 } };
    new BroadcastChannel('regie-led').postMessage({ t: 'state', show: st.show, live: st.live, opt: st.opt });
  });
  // Marge avant saccades : mesurée dès que la sortie joue, avec la vidéo et le temps de préparation des images.
  await regie.locator('#health').click();
  await expect(regie.locator('.hp-marge .hp-bar')).toBeVisible({ timeout: 15_000 });
  await expect(regie.locator('.hp-marge')).toContainText(/(bonne|moyenne|faible|épuisée) · \d+ %/);
  if (process.env.REGIE_LED_SHOT) await regie.locator('#health-panel').screenshot({ path: process.env.REGIE_LED_SHOT });
  await expect.poll(async () => {
    const d = await regie.evaluate(() => fetch('/api/diag').then(r => r.json()));
    const s = (d.sortie?.sources || []).find(x => x.type === 'video' && x.ready);
    return s ? `${s.w}x${s.h}` : 'pas encore';
  }, { timeout: 30_000 }).toBe('1920x1080');

  // Fermer la sortie : les conversions reprennent.
  await out.close();
  await expect.poll(async () => (await status()).paused, { timeout: 15_000 }).toBe(false);
  expect(outErrors, 'erreurs JavaScript dans la sortie').toEqual([]);
  expect(pageErrors, 'erreurs JavaScript dans la régie').toEqual([]);
  // L'original est intact à côté de la copie.
  const media = path.join(root, 'Régie LED', 'media');
  expect(fs.statSync(path.join(media, 'Boucle 4K.mp4')).size).toBe(fs.statSync(file).size);
  expect(fs.readdirSync(path.join(media, '.optimise')).length).toBe(1);
});
