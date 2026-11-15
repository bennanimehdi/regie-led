/* Tests de bout en bout sur l'APPLICATION EMPAQUETÉE (celle qu'on installe), Mac et Windows : npm run package:dir && npm run e2e
 * Chaque test a son propre profil et son propre dossier « Régie LED » temporaires (REGIE_LED_PROFILE / REGIE_LED_DIR) :
 * les vrais shows et médias ne sont jamais touchés, et l'application installée peut rester ouverte à côté. */
import { test, expect, _electron as electron } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
  app = await electron.launch({
    executablePath: executable(),
    env: { ...process.env, REGIE_LED_PROFILE: path.join(root, 'profil'), REGIE_LED_DIR: path.join(root, 'Régie LED') },
    timeout: 60_000,
  });
  regie = await app.firstWindow();
  regie.on('pageerror', e => pageErrors.push(e.message));
  await regie.waitForLoadState('domcontentloaded');
});

test.afterEach(async () => {
  // Fenêtres détruites d'abord : sinon « La sortie est ouverte » (boîte de dialogue) bloquerait la fermeture.
  await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {});
  await app?.close().catch(() => {});
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

test('démarrage : la régie s’ouvre sans erreur @critical', async () => {
  await expect(regie).toHaveTitle(/Régie LED/);
  await expect(regie.locator('#grid')).toBeVisible({ timeout: 20_000 });
  await expect(regie.locator('#tabs')).toBeVisible();
  await regie.waitForTimeout(1500);           // laisse passer l'initialisation (WebGL, show, médiathèque)
  expect(pageErrors, 'erreurs JavaScript dans la régie').toEqual([]);
});

test('« ＋ Calque » est enregistré dans le dossier Régie LED @critical', async () => {
  const add = regie.locator('[data-act="add-layer"]');
  await expect(add).toBeVisible({ timeout: 20_000 });
  const show = path.join(root, 'Régie LED', 'data', 'show.json');
  const layers = () => { try { return JSON.parse(fs.readFileSync(show, 'utf8')).layers.length; } catch { return 0; } };
  await add.click();
  await expect.poll(layers, { timeout: 15_000, message: 'show.json enregistré dans REGIE_LED_DIR avec le calque ajouté' }).toBe(4);
  // Relancer la régie : le calque ajouté est toujours là (le show est relu depuis le disque).
  await regie.reload();
  await expect(regie.locator('[data-act="add-layer"]')).toBeVisible({ timeout: 20_000 });
  expect(await regie.evaluate(() => fetch('/api/show').then(r => r.json()).then(s => s.layers.length))).toBe(4);
  expect(pageErrors, 'erreurs JavaScript dans la régie').toEqual([]);
});

test('ouvrir la sortie : une 2e fenêtre affiche output.html @critical', async () => {
  await expect(regie.locator('#open-out')).toBeVisible({ timeout: 20_000 });
  const [out] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.locator('#open-out').click()]);
  await out.waitForLoadState('domcontentloaded');
  expect(out.url()).toContain('output.html');
  const outErrors = [];
  out.on('pageerror', e => outErrors.push(e.message));
  await out.waitForTimeout(1500);
  expect(outErrors, 'erreurs JavaScript dans la sortie').toEqual([]);
  expect(pageErrors, 'erreurs JavaScript dans la régie').toEqual([]);
});

test('le serveur local ne sert que l’application (pas les fichiers du disque) @critical', async () => {
  const codes = await regie.evaluate(async () => Promise.all(['/', '/api/show', '/package.json', '/electron/main.js', '/data/show.json']
    .map(p => fetch(p).then(r => r.status))));
  expect(codes.slice(0, 2)).toEqual([200, 200]);
  for (const c of codes.slice(2)) expect(c).not.toBe(200);
});
