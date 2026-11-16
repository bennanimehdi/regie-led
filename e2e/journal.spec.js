/* Enregistreur de diagnostic dans l'application empaquetée : écrit sans le serveur local, note les événements de l'ordinateur
 * (veille, écran verrouillé…) et les trous (régie figée). Dossiers temporaires : les vraies données ne sont jamais touchées. */
import { test, expect, _electron as electron } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function executable() {
  if (process.env.REGIE_LED_EXE) return process.env.REGIE_LED_EXE;
  if (process.platform === 'win32') return path.resolve('dist/win-unpacked/Regie LED.exe');
  const dir = fs.readdirSync('dist').find(d => /^mac/.test(d));
  return path.resolve('dist', dir, 'Regie LED.app/Contents/MacOS/Regie LED');
}

test('journal : événements système et trous notés dans le fichier @critical', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-led-e2e-'));
  const app = await electron.launch({ executablePath: executable(), timeout: 60_000,
    env: { ...process.env, REGIE_LED_PROFILE: path.join(root, 'profil'), REGIE_LED_DIR: path.join(root, 'Régie LED') } });
  try {
    const regie = await app.firstWindow();
    await expect(regie.locator('#grid')).toBeVisible({ timeout: 20_000 });
    await regie.waitForTimeout(2000);
    await app.evaluate(({ powerMonitor }) => powerMonitor.emit('lock-screen'));
    await regie.evaluate(() => { const t = Date.now(); while (Date.now() - t < 6000) { /* régie figée 6 s */ } });
    await regie.waitForTimeout(7000);                     // une mesure après le trou, puis un enregistrement (toutes les 5 s)
    const dir = path.join(root, 'Régie LED', 'data', 'journaux');
    const lines = fs.readdirSync(dir).flatMap(n => fs.readFileSync(path.join(dir, n), 'utf8').trim().split('\n')).map(l => JSON.parse(l));
    expect(lines.some(l => l.k === 'systeme' && l.quoi === 'écran verrouillé')).toBe(true);
    expect(lines.some(l => l.k === 'trou' && l.secondes >= 5)).toBe(true);
    expect(lines.some(l => l.k === 'sante-detail' && Array.isArray(l.sorties))).toBe(true);   // ce que montre le panneau Santé
    expect(lines.find(l => l.k === 'debut')?.webgl).toBeTruthy();                          // carte graphique réellement utilisée
    expect(lines.filter(l => l.k === 'mesure').length).toBeGreaterThanOrEqual(3);
  } finally {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {});
    await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
});
