/* global process, console, window */
// Essais réels sur la télé branchée : ouvre la sortie, bascule le plein écran, change d'écran, compte les recalages et mesure.
// À lancer avec un écran externe branché : npm run package:dir -- --mac --arm64 && node scripts/essai-tele.mjs
// REGIE_LED_EXE : autre application à essayer ; REGIE_LED_DIR : copie de « Documents/Régie LED » (sinon dossier vide temporaire).
import { _electron as electron } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-led-tele-'));
const exe = process.env.REGIE_LED_EXE || path.resolve('dist', fs.readdirSync('dist').find(d => /^mac/.test(d)) || 'win-unpacked', process.platform === 'win32' ? 'Regie LED.exe' : 'Regie LED.app/Contents/MacOS/Regie LED');
const app = await electron.launch({ executablePath: exe, env: { ...process.env, REGIE_LED_PROFILE: path.join(root, 'profil'), REGIE_LED_DIR: process.env.REGIE_LED_DIR || path.join(root, 'Régie LED') }, timeout: 60000 });
const regie = await app.firstWindow(); const errs = []; regie.on('pageerror', e => errs.push(e.message));
await regie.locator('#open-out').waitFor({ timeout: 20000 });
const ecrans = await app.evaluate(({ screen }) => screen.getAllDisplays().map(d => ({ id: d.id, label: d.label, b: d.bounds, s: d.scaleFactor, internal: d.internal })));
console.log('écrans', JSON.stringify(ecrans));
await app.evaluate(({ screen }) => { globalThis.__ev = []; screen.on('display-metrics-changed', (_e, d, c) => globalThis.__ev.push(c.join('+'))); });
const [out] = await Promise.all([app.waitForEvent('window', { timeout: 20000 }), regie.locator('#open-out').click()]);
await out.waitForLoadState('domcontentloaded'); await regie.waitForTimeout(3000);
const etat = () => app.evaluate(({ BrowserWindow, screen }) => { const w = BrowserWindow.getAllWindows().find(x => /output\.html/.test(x.webContents.getURL())); const b = w.getBounds(), d = screen.getDisplayMatching(b); return { b, ecran: d.label, ecranB: d.bounds, fs: w.isSimpleFullScreen() || w.isFullScreen() }; });
const ping = async () => { const t = Date.now(); await regie.evaluate(() => 1); return Date.now() - t; };
console.log('ouverte', JSON.stringify(await etat()));
for (let i = 0; i < 6; i++) {
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find(x => /output\.html/.test(x.webContents.getURL())); if (process.platform === 'darwin') w.setSimpleFullScreen(!w.isSimpleFullScreen()); else w.setFullScreen(!w.isFullScreen()); });
  await regie.waitForTimeout(1500);
  console.log('bascule', i + 1, JSON.stringify(await etat()), 'réponse régie', await ping(), 'ms');
}
// Changer d'écran depuis la régie (onglet Outputs) : télé → écran du Mac → automatique
const tv = ecrans.find(e => !e.internal), mac = ecrans.find(e => e.internal);
for (const v of [mac?.id, 'window', 'auto']) {
  await regie.evaluate(x => window.regieDesktop.setOutputDisplay('main', x), v); await regie.waitForTimeout(2000);
  console.log('écran choisi', v, JSON.stringify(await etat()), 'réponse régie', await ping(), 'ms');
}
await regie.waitForTimeout(15000);   // laisse la marge se mesurer
console.log('évènements écran', JSON.stringify(await app.evaluate(() => globalThis.__ev)));
console.log('cpu', JSON.stringify(await app.evaluate(({ app }) => app.getAppMetrics().map(m => [m.type, Math.round(m.cpu.percentCPUUsage)]))));
console.log('erreurs', JSON.stringify(errs), 'tv', tv?.label);
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {});
await app.close().catch(() => {});
fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
