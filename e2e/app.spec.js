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
  // Démarrage vraiment fini : sa dernière étape (setPrep) écrit le mode Préparation. Un essai qui le changeait avant était annulé, et la
  // sortie restait noire (Lenovo, 24/12 : « ⚑ Problème » filmait du noir dans la suite complète, jamais seul).
  await regie.waitForFunction(() => globalThis.localStorage.getItem('regieLed.prep') !== null, null, { timeout: 30_000 });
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

test('plein écran de la sortie : un écran qui annonce des changements ne fait pas boucler la régie @critical', async () => {
  // 18/12, Mac + télé HAIER : chaque plein écran changeait la zone utile de l'écran, macOS l'annonçait, la régie recalait la
  // sortie en refaisant le plein écran… des milliers de fois par seconde, régie figée. On rejoue ce comportement d'écran ici.
  await expect(regie.locator('#open-out')).toBeVisible({ timeout: 20_000 });
  const [out] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.locator('#open-out').click()]);
  await out.waitForLoadState('domcontentloaded');
  await app.evaluate(({ BrowserWindow, screen }) => {
    const w = BrowserWindow.getAllWindows().find(x => /output\.html/.test(x.webContents.getURL()));
    const d = screen.getDisplayMatching(w.getBounds());
    globalThis.__fsCalls = 0;
    for (const k of ['setSimpleFullScreen', 'setFullScreen']) {
      const orig = w[k].bind(w);
      w[k] = on => { globalThis.__fsCalls++; orig(on); for (let i = 0; i < 2; i++) setTimeout(() => screen.emit('display-metrics-changed', {}, d, ['workArea']), 5); };
    }
    if (process.platform === 'darwin') w.setSimpleFullScreen(true); else w.setFullScreen(true);
    globalThis.__fsCalls = 0;
    screen.emit('display-metrics-changed', {}, d, ['bounds', 'workArea']);    // la télé change vraiment de taille
  });
  await regie.waitForTimeout(4000);
  const t0 = Date.now(), calls = await app.evaluate(() => globalThis.__fsCalls);
  expect(Date.now() - t0, 'la régie répond tout de suite').toBeLessThan(1000);
  expect(calls, 'plein écran refait au plus une fois (sortie puis retour)').toBeLessThanOrEqual(2);
  // Et un vrai changement de taille recale toujours : sortie rétrécie, l'écran annonce « bounds » → elle reprend tout l'écran.
  await app.evaluate(({ BrowserWindow, screen }) => {
    const w = BrowserWindow.getAllWindows().find(x => /output\.html/.test(x.webContents.getURL())), d = screen.getDisplayMatching(w.getBounds());
    w.setBounds({ x: d.bounds.x, y: d.bounds.y, width: 800, height: 600 });
    screen.emit('display-metrics-changed', {}, d, ['bounds']);
  });
  await regie.waitForTimeout(2500);
  const fits = await app.evaluate(({ BrowserWindow, screen }) => {
    const w = BrowserWindow.getAllWindows().find(x => /output\.html/.test(x.webContents.getURL())), b = w.getBounds(), d = screen.getDisplayMatching(b).bounds;
    return b.width === d.width && b.height === d.height;
  });
  expect(fits, 'la sortie couvre de nouveau tout son écran').toBe(true);
  expect(pageErrors, 'erreurs JavaScript dans la régie').toEqual([]);
});

test('le serveur local ne sert que l’application (pas les fichiers du disque) @critical', async () => {
  const codes = await regie.evaluate(async () => Promise.all(['/', '/api/show', '/package.json', '/electron/main.js', '/data/show.json']
    .map(p => fetch(p).then(r => r.status))));
  expect(codes.slice(0, 2)).toEqual([200, 200]);
  for (const c of codes.slice(2)) expect(c).not.toBe(200);
});

test('raccourci d’un effet : la même touche allume puis éteint, direct à la sortie', async () => {
  await expect(regie.locator('#grid')).toBeVisible({ timeout: 20_000 });
  await regie.evaluate(() => globalThis.localStorage.setItem('regieLed.prep', '1'));      // mode Préparation, comme en régie
  await regie.reload();
  const cell = name => regie.locator('#grid .cell[data-clip]', { hasText: name });
  await expect(cell('Plasma or')).toBeVisible({ timeout: 20_000 });
  const atOutput = () => regie.evaluate(() => {
    const st = JSON.parse(globalThis.localStorage.getItem('regieLed.state') || '{}');
    return Object.values(st.live?.layers || {}).map(L => st.show.clips[L.clipId]?.name).filter(Boolean).join(',');
  });
  const assign = async (name, key) => {
    await cell(name).click();
    await regie.locator('#inspector [data-act="key-clip"]').click();
    await regie.keyboard.press(key);
    await expect(regie.locator('#inspector [data-keymode]')).toHaveValue(/^clip/);
  };
  const mode = v => regie.locator('#inspector [data-keymode]').selectOption(v);
  await assign('Plasma or', 'F7'); await mode('cliptoggle');
  await assign('Dégradé bleu', 'F8'); await mode('cliptoggle');
  expect(await atOutput(), 'rien à la sortie avant l’appui').toBe('');

  await regie.keyboard.press('F7'); await expect.poll(atOutput).toBe('Plasma or');
  await regie.keyboard.press('F8'); await expect.poll(atOutput).toBe('Dégradé bleu');     // même calque : remplace
  await regie.keyboard.press('F8'); await expect.poll(atOutput).toBe('');
  // Touche gardée enfoncée : un seul changement, pas de clignotement.
  await regie.keyboard.down('F7'); await regie.keyboard.down('F7'); await regie.keyboard.up('F7');
  await expect.poll(atOutput).toBe('Plasma or');
  await regie.waitForTimeout(500); expect(await atOutput()).toBe('Plasma or');

  // « Changer » remplace l'ancienne touche ; l'autre façon d'agir (préparation) reste disponible.
  await assign('Plasma or', 'F9');
  await regie.keyboard.press('F7'); await regie.waitForTimeout(500); expect(await atOutput()).toBe('Plasma or');
  await regie.keyboard.press('F9'); await expect.poll(atOutput).toBe('');
  await regie.locator('#inspector [data-keymode]').selectOption('clip');
  await regie.keyboard.press('F9'); await regie.waitForTimeout(500); expect(await atOutput()).toBe('');
  await regie.keyboard.press('Enter'); await expect.poll(atOutput).toBe('Plasma or');
  expect(pageErrors, 'erreurs JavaScript dans la régie').toEqual([]);
});

test('raccourci d’un effet : appui court = préparation, appui long = sortie, nouvel appui = éteint', async () => {
  await expect(regie.locator('#grid')).toBeVisible({ timeout: 20_000 });
  await regie.evaluate(() => globalThis.localStorage.setItem('regieLed.prep', '1'));
  await regie.reload();
  const cell = regie.locator('#grid .cell[data-clip]', { hasText: 'Plasma or' });
  await expect(cell).toBeVisible({ timeout: 20_000 });
  const onAir = /\bplaying\b/, staged = /\bstaged\b/, key = regie.keyboard;
  await cell.click();
  await regie.locator('#inspector [data-act="key-clip"]').click();
  await key.press('F7');
  await expect(regie.locator('#inspector [data-keymode]')).toHaveValue('cliphold');       // choix d'office pour un effet
  await expect(cell).toHaveClass(staged);

  await key.press('F7'); await expect(cell).not.toHaveClass(staged);                      // déjà préparé : retiré
  await key.press('F7'); await expect(cell).toHaveClass(staged);                          // court : préparation seulement
  await regie.waitForTimeout(1300); await expect(cell).not.toHaveClass(onAir);            // relâchée : ne part jamais toute seule
  await key.down('F7'); await regie.waitForTimeout(150); await key.down('F7');            // long (avec répétition automatique)
  await expect(cell).not.toHaveClass(onAir);
  await expect(cell).toHaveClass(onAir, { timeout: 2000 });
  await key.down('F7'); await key.up('F7'); await expect(cell).toHaveClass(onAir);        // relâcher après l'envoi n'éteint pas
  await key.down('F7'); await expect(cell).not.toHaveClass(onAir);                        // nouvel appui : éteint aussitôt
  await regie.waitForTimeout(1300); await key.up('F7');
  await expect(cell).not.toHaveClass(onAir); await expect(cell).not.toHaveClass(staged);  // et ne se rallume pas si on garde la touche
  // Fenêtre quittée pendant l'appui : rien ne part à la sortie.
  await key.down('F7'); await regie.evaluate(() => globalThis.dispatchEvent(new Event('blur')));
  await regie.waitForTimeout(1300); await expect(cell).not.toHaveClass(onAir); await key.up('F7');
  expect(pageErrors, 'erreurs JavaScript dans la régie').toEqual([]);
});

test('télé débranchée : la régie le dit clairement, et le message s’efface quand elle revient', async () => {
  await expect(regie.locator('#grid')).toBeVisible({ timeout: 20_000 });
  const [out] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.locator('#open-out').click()]);
  await out.waitForFunction(() => globalThis.__eng?.show);
  // Écran externe imité : tant que tele = true, la fenêtre de sortie est « vue » dessus ; puis il disparaît de la liste.
  await app.evaluate(({ screen, BrowserWindow }) => {
    const vrai = screen.getDisplayMatching.bind(screen), tous = screen.getAllDisplays.bind(screen), pc = tous()[0], tele = { ...pc, id: 987654, label: 'TÉLÉ ESSAI', displayFrequency: 60 };
    const same = (a, b) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
    globalThis.__tele = true;
    screen.getAllDisplays = () => (globalThis.__tele ? [pc, tele] : [pc]);
    screen.getDisplayMatching = r => { const w = BrowserWindow.getAllWindows().find(x => x.webContents.getURL().includes('output.html')); return w && same(w.getBounds(), r) ? (globalThis.__tele ? tele : pc) : pc.id === vrai(r).id ? vrai(r) : pc; };
  });
  const status = regie.locator('#out-status'), toast = regie.locator('#toast');
  await regie.waitForTimeout(3500); await expect(status).not.toContainText('débranché');
  await app.evaluate(() => { globalThis.__tele = false; });
  await expect(status).toContainText('Écran « TÉLÉ ESSAI » débranché', { timeout: 10_000 });
  await expect(toast).toContainText('vérifie le câble'); await expect(regie.locator('#health')).toHaveClass(/\bbad\b/);
  await app.evaluate(() => { globalThis.__tele = true; });
  await expect(status).not.toContainText('débranché', { timeout: 10_000 }); await expect(regie.locator('#health')).not.toHaveClass(/\bbad\b/);
  await expect(toast).toBeHidden({ timeout: 9000 });
  expect(pageErrors, 'erreurs JavaScript dans la régie').toEqual([]);
});

test('régie rechargée juste après un lancement : le mur est retrouvé tel quel', async () => {
  await expect(regie.locator('#grid')).toBeVisible({ timeout: 20_000 });
  await regie.evaluate(() => globalThis.localStorage.setItem('regieLed.prep', '0')); await regie.reload();
  const cell = regie.locator('#grid .cell[data-clip]', { hasText: 'Plasma or' }); await expect(cell).toBeVisible({ timeout: 20_000 });
  await regie.waitForTimeout(1000);                                                       // copie locale écrite, plus rien en attente
  // Show enregistré d'abord : un show neuf, jamais modifié, reçoit de nouveaux identifiants à chaque chargement.
  await regie.evaluate(async () => { const s = JSON.parse(globalThis.localStorage.getItem('regieLed.state')).show; await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s) }); });
  // Clic et rechargement dans la même milliseconde : bien avant les 300 ms d'attente de la copie locale.
  await Promise.all([regie.waitForEvent('load'), cell.evaluate(el => { el.click(); globalThis.setTimeout(() => globalThis.location.reload(), 20); })]);
  await expect(cell).toHaveClass(/\bplaying\b/, { timeout: 20_000 });
  expect(pageErrors, 'erreurs JavaScript dans la régie').toEqual([]);
});

test('accès rapide : une affiche prend la place du reste, dans toutes les scènes', async () => {
  await expect(regie.locator('#grid')).toBeVisible({ timeout: 20_000 });
  await regie.evaluate(() => globalThis.localStorage.setItem('regieLed.prep', '1'));
  await regie.reload();
  const grid = name => regie.locator('#grid .cell[data-clip]', { hasText: name }), slot = i => regie.locator(`#scenebar .qk[data-quick="${i}"]`);
  const onAir = /\bplaying\b/, staged = /\bstaged\b/;
  await expect(grid('Plasma or')).toBeVisible({ timeout: 20_000 });
  await expect(regie.locator('#scenebar .qk.empty')).toHaveCount(3);
  await grid('Dégradé bleu').dragTo(slot(0));
  await expect(slot(0)).toContainText('Dégradé bleu'); await expect(grid('Dégradé bleu')).toBeVisible();      // copié : la case reste

  // Un fond et un titre à la sortie.
  await grid('Plasma or').click(); await grid('Bienvenue').click(); await regie.keyboard.press('Enter');
  await expect(grid('Bienvenue')).toHaveClass(onAir);
  await slot(0).click({ position: { x: 20, y: 15 } });                                     // clic : préparation seulement
  await expect(slot(0)).toHaveClass(staged); await expect(grid('Bienvenue')).toHaveClass(onAir);
  await slot(0).click({ position: { x: 20, y: 15 } }); await expect(slot(0)).not.toHaveClass(staged);          // retirée : la préparation revient à la sortie
  await slot(0).click({ position: { x: 20, y: 15 }, delay: 700 });                         // appui long : sortie, le reste s'efface
  await expect(slot(0)).toHaveClass(onAir);
  await expect(grid('Bienvenue')).not.toHaveClass(onAir); await expect(grid('Plasma or')).not.toHaveClass(onAir);
  if (process.env.REGIE_LED_SHOT) await regie.screenshot({ path: process.env.REGIE_LED_SHOT });
  await slot(0).click({ position: { x: 20, y: 15 } }); await expect(slot(0)).not.toHaveClass(onAir);           // éteinte

  // Autre scène, puis rechargement : la place est toujours là et marche.
  await regie.locator('[data-act="scene-add"]').click();
  await slot(0).click({ position: { x: 20, y: 15 }, delay: 700 }); await expect(slot(0)).toHaveClass(onAir);
  await expect(regie.locator('#save-state')).toHaveText('Enregistré', { timeout: 5000 });
  await regie.reload(); await expect(slot(0)).toContainText('Dégradé bleu', { timeout: 20_000 });
  await expect(slot(0)).toHaveClass(onAir);
  // Raccourci clavier sur la place, puis vider.
  await slot(0).hover(); await slot(0).locator('[data-act="quick-edit"]').click();
  await regie.locator('#inspector [data-act="key-clip"]').click(); await regie.keyboard.press('F6');
  await regie.locator('#inspector [data-keymode]').selectOption('cliphold');
  await regie.keyboard.press('F6'); await expect(slot(0)).not.toHaveClass(onAir);
  await slot(0).hover(); await slot(0).locator('[data-act="quick-del"]').click();
  await expect(regie.locator('#scenebar .qk.empty')).toHaveCount(3);
  expect(pageErrors, 'erreurs JavaScript dans la régie').toEqual([]);
});

test('accès rapide : choisir la zone, les autres écrans continuent', async () => {
  await expect(regie.locator('#grid')).toBeVisible({ timeout: 20_000 });
  // Show à deux zones : un calque par écran (« Écran 1 », « Écran 2 »), plus un fond et des titres.
  await regie.evaluate(async () => {
    const s = await fetch('/api/show').then(r => r.json()).catch(() => null) || {};
    const M = await import('/js/model.js'), show = s.layers ? M.normalizeShow(s) : M.defaultShow();
    const z1 = show.slices[0], z2 = M.newSlice(show, 'Droite'); z1.name = 'Gauche'; z1.src = { x: 0, y: 0, w: 960, h: 1080 }; z2.src = { x: 960, y: 0, w: 960, h: 1080 }; show.slices.push(z2);
    show.layers[1].zone = z1.id; show.layers[2].zone = z2.id;
    const put = (l, name) => { const c = M.newClip('gen', { name }); show.clips[c.id] = c; show.cells[show.layers[l].id][4] = c.id; };
    put(1, 'Boucle G'); put(2, 'Boucle D');
    await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(show) });
    globalThis.localStorage.clear(); globalThis.localStorage.setItem('regieLed.prep', '1');
  });
  await regie.reload();
  const grid = name => regie.locator('#grid .cell[data-clip]', { hasText: name }), slot = regie.locator('#scenebar .qk[data-quick="0"]');
  const onAir = /\bplaying\b/, long = { position: { x: 20, y: 15 }, delay: 700 };
  await expect(grid('Boucle G')).toBeVisible({ timeout: 20_000 });
  await grid('Dégradé bleu').dragTo(slot);
  await expect(slot.locator('.qk-z')).toHaveValue('all');
  await grid('Boucle G').click(); await grid('Boucle D').click(); await regie.keyboard.press('Enter');
  await expect(grid('Boucle D')).toHaveClass(onAir);

  await slot.locator('.qk-z').selectOption({ label: '2 · Droite' });
  await expect(slot).not.toHaveClass(/staged|playing/);                                   // choisir la zone ne lance rien
  await slot.click(long); await expect(slot).toHaveClass(onAir);
  await expect(grid('Boucle D')).not.toHaveClass(onAir); await expect(grid('Boucle G')).toHaveClass(onAir);    // l'autre écran continue
  if (process.env.REGIE_LED_SHOT) { await regie.waitForTimeout(900); await regie.screenshot({ path: process.env.REGIE_LED_SHOT }); }
  // Les 3 places remplies tiennent sur une seule ligne, même dans une fenêtre de portable.
  await grid('Plasma or').dragTo(regie.locator('#scenebar .qk[data-quick="1"]')); await grid('Bandes').dragTo(regie.locator('#scenebar .qk[data-quick="2"]'));
  await expect(regie.locator('#scenebar .qk.empty')).toHaveCount(0);
  for (const [width, height] of [[1280, 720], [1024, 700]]) {                             // portable, puis plus petite fenêtre courante
    await app.evaluate(({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0].setBounds({ x: 0, y: 0, ...b }), { width, height }); await regie.waitForTimeout(400);
    const bar = await regie.locator('#scenebar').boundingBox(), qk = await Promise.all([0, 1, 2].map(i => regie.locator(`#scenebar .qk[data-quick="${i}"]`).boundingBox()));
    if (bar.width > 640) expect(bar.height, `barre des scènes sur une ligne (${bar.width} px)`).toBeLessThan(60);
    expect(qk.every(b => b.y === qk[0].y && b.width > 100 && b.x + b.width <= bar.x + bar.width), `3 places côte à côte et lisibles (${JSON.stringify(qk)})`).toBe(true);
  }
  if (process.env.REGIE_LED_SHOT) await regie.locator('#scenebar').screenshot({ path: process.env.REGIE_LED_SHOT });
  await slot.locator('.qk-z').selectOption({ label: '1 · Gauche' });                      // déplacée pendant qu'elle est à la sortie
  await expect(slot).toHaveClass(onAir); await expect(grid('Boucle G')).not.toHaveClass(onAir);
  await slot.locator('.qk-z').selectOption('all'); await expect(slot).toHaveClass(onAir);
  await slot.click({ position: { x: 20, y: 15 } }); await expect(slot).not.toHaveClass(onAir);
  expect(pageErrors, 'erreurs JavaScript dans la régie').toEqual([]);
});

test('accès rapide : le mur ne change jamais par surprise (retrait, place remplacée, place refusée)', async () => {
  await expect(regie.locator('#grid')).toBeVisible({ timeout: 20_000 });
  await regie.evaluate(async () => {
    const M = await import('/js/model.js'), show = M.defaultShow(), z1 = show.slices[0], z2 = M.newSlice(show, 'Droite');
    z1.name = 'Gauche'; z1.src = { x: 0, y: 0, w: 960, h: 1080 }; z2.src = { x: 960, y: 0, w: 960, h: 1080 }; show.slices.push(z2); show.layers[1].zone = z1.id; show.layers[2].zone = z2.id;
    await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(show) });
    globalThis.localStorage.clear(); globalThis.localStorage.setItem('regieLed.prep', '1');
  });
  await regie.reload();
  const grid = name => regie.locator('#grid .cell[data-clip]', { hasText: name }), slot = i => regie.locator(`#scenebar .qk[data-quick="${i}"]`), tap = { position: { x: 20, y: 15 } }, long = { ...tap, delay: 700 };
  await expect(grid('Plasma or')).toBeVisible({ timeout: 20_000 });
  // Ce que la sortie reçoit vraiment : noms des clips à l'antenne, dans le dernier état envoyé.
  await regie.evaluate(() => { const c = new globalThis.BroadcastChannel('regie-led'); c.onmessage = e => { if (e.data.t === 'state') globalThis.__mur = Object.values(e.data.live.layers).map(L => L.clipId && (e.data.show.clips[L.clipId]?.name || 'DISPARU')).filter(Boolean); }; });
  const wall = () => regie.evaluate(() => globalThis.__mur);
  await grid('Dégradé bleu').dragTo(slot(0)); await grid('Bandes').dragTo(slot(1));
  await slot(0).locator('.qk-z').selectOption({ label: '1 · Gauche' }); await slot(1).locator('.qk-z').selectOption({ label: '2 · Droite' });

  await slot(0).click(tap); await slot(1).click(tap);
  await expect(slot(0)).toHaveClass(/staged/); await expect(slot(1)).toHaveClass(/staged/);
  await slot(1).click(tap); await expect(slot(1)).not.toHaveClass(/staged/);
  await expect(slot(0)).toHaveClass(/staged/);                                             // retirer l'une ne retire pas l'autre

  await slot(0).click(long); await expect(slot(0)).toHaveClass(/playing/);
  await grid('Plasma or').dragTo(slot(0)); await expect(slot(0)).toContainText('Plasma or');      // nouvelle affiche dans la place
  await regie.waitForTimeout(400); expect(await wall()).toEqual(['Dégradé bleu']);               // l'ancienne reste sur le mur

  await regie.locator('[data-act="scene-add"]').click();
  while (await regie.locator('#grid [data-act="mute"]:not(.on)').count()) await regie.locator('#grid [data-act="mute"]:not(.on)').first().click();      // aucun calque libre
  await slot(1).click(long); await regie.locator('#grid .l-op').first().fill('0.5');
  await regie.waitForTimeout(400); expect(await wall()).toEqual(['Dégradé bleu']);               // refusée : le mur n'a pas bougé
  expect(pageErrors, 'erreurs JavaScript dans la régie').toEqual([]);
});

test('⚑ Problème : photos d’avant, vidéo d’après, tout dans un seul fichier', async () => {
  await expect(regie.locator('#grid')).toBeVisible({ timeout: 20_000 });
  await regie.evaluate(() => globalThis.localStorage.setItem('regieLed.prep', '0')); await regie.reload();
  const [out] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.locator('#open-out').click()]);
  const outErrors = []; out.on('pageerror', e => outErrors.push(e.message));
  await regie.locator('#grid .cell[data-clip]', { hasText: 'Plasma or' }).click();
  await regie.waitForTimeout(4000);
  await regie.keyboard.press('p');
  await expect(regie.locator('#problem')).toHaveClass(/\bon\b/);
  await expect(regie.locator('#problem')).not.toHaveClass(/\bon\b/, { timeout: 50_000 });
  const dir = path.join(root, 'Régie LED', 'data', 'problemes'), d = path.join(dir, fs.readdirSync(dir)[0]), files = fs.readdirSync(d);
  expect(files, 'journal : ' + JSON.stringify(await regie.evaluate(() => globalThis.document.querySelector('#toast')?.textContent))).toEqual(expect.arrayContaining(['etat.json', 'regie-debut.jpg', 'regie-fin.jpg', 'sortie-main-apres.webm']));
  const shots = files.filter(f => f.startsWith('sortie-main-avant-')); expect(shots.length).toBeGreaterThan(4);
  expect(fs.statSync(path.join(d, 'sortie-main-apres.webm')).size).toBeGreaterThan(20_000);
  // La dernière photo montre bien l'effet (pas une image noire) : lecture d'un pixel au centre.
  const jpg = fs.readFileSync(path.join(d, shots[0])).toString('base64');
  const lum = await regie.evaluate(async b => { const bmp = await globalThis.createImageBitmap(await (await fetch('data:image/jpeg;base64,' + b)).blob()), c = new globalThis.OffscreenCanvas(8, 8).getContext('2d'); c.drawImage(bmp, 0, 0, 8, 8); return c.getImageData(0, 0, 8, 8).data.reduce((x, y, i) => x + (i % 4 === 3 ? 0 : y), 0) / 192; }, jpg);
  expect(lum).toBeGreaterThan(20);
  if (process.env.REGIE_LED_PB) fs.cpSync(d, process.env.REGIE_LED_PB, { recursive: true });

  await regie.locator('#health').click();
  await regie.locator('[data-pb-note]').first().click();
  await expect(regie.locator('.ask-input')).toBeFocused();
  await regie.keyboard.type('essai'); await regie.keyboard.press('Enter');
  await expect(regie.locator('.hp-pb')).toContainText('essai');
  if (process.env.REGIE_LED_PB) await regie.locator('#health-panel').screenshot({ path: path.join(process.env.REGIE_LED_PB, 'panneau.png') });
  const zip = await regie.evaluate(async () => { const b = new Uint8Array(await (await fetch(globalThis.document.querySelector('[data-act="jr-save"]').href)).arrayBuffer()); return [b.length, b[0], b[1]]; });
  expect(zip[0]).toBeGreaterThan(50_000); expect(zip.slice(1)).toEqual([0x50, 0x4b]);
  expect(outErrors, 'erreurs JavaScript dans la sortie').toEqual([]); expect(pageErrors, 'erreurs JavaScript dans la régie').toEqual([]);
});

test('⚑ Problème : une sortie qui rame (1 à 2 images/s) donne quand même ses photos et sa vidéo', async () => {
  await expect(regie.locator('#grid')).toBeVisible({ timeout: 20_000 });
  await regie.evaluate(() => globalThis.localStorage.setItem('regieLed.prep', '0')); await regie.reload();
  const [out] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.locator('#open-out').click()]);
  await regie.locator('#grid .cell[data-clip]', { hasText: 'Plasma or' }).click();
  await regie.waitForTimeout(3000);
  await out.evaluate(() => { const f = () => { const t = performance.now(); while (performance.now() - t < 600) { /* occupée */ } globalThis.requestAnimationFrame(f); }; f(); });
  await regie.waitForTimeout(3000);
  await regie.keyboard.press('p'); await expect(regie.locator('#problem')).toHaveClass(/\bon\b/);
  await expect(regie.locator('#problem')).not.toHaveClass(/\bon\b/, { timeout: 50_000 });
  const dir = path.join(root, 'Régie LED', 'data', 'problemes'), files = fs.readdirSync(path.join(dir, fs.readdirSync(dir)[0]));
  expect(files).toContain('sortie-main-apres.webm'); expect(files.filter(f => f.startsWith('sortie-main-avant-')).length).toBeGreaterThan(2);
});

test('télécommande : activée dans Réglages, le téléphone prépare, envoie, éteint ; bloqué si la régie part', async () => {
  await expect(regie.locator('#grid')).toBeVisible({ timeout: 20_000 });
  await regie.evaluate(() => globalThis.localStorage.setItem('regieLed.prep', '1')); await regie.reload();
  await regie.locator('[data-tab="reglages"]').click();
  await expect(regie.locator('.rc')).toHaveCount(0);
  await regie.locator('#rc-on').check();
  await expect(regie.locator('#rc-on')).toBeChecked();
  const info = await regie.evaluate(async () => (await fetch('/api/telecommande')).json());
  expect(info.key).toMatch(/^[A-Z2-9]{8}$/); expect(info.port).toBeGreaterThan(0);
  const opening = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }, url) => { new BrowserWindow({ width: 390, height: 780, webPreferences: { backgroundThrottling: false } }).loadURL(url); }, `http://127.0.0.1:${info.port}/#${info.key}`);
  const phone = await opening, errors = []; phone.on('pageerror', e => errors.push(e.message));
  // Mini écran : couleur moyenne de l'image reçue (l'effet or se voit, le noir aussi).
  const lum = id => phone.evaluate(async i => { const im = globalThis.document.querySelector(`#scr-${i} img`); if (!im.src) return -1; await im.decode().catch(() => {}); const c = new globalThis.OffscreenCanvas(8, 8).getContext('2d'); c.drawImage(im, 0, 0, 8, 8); return c.getImageData(0, 0, 8, 8).data.reduce((x, y, k) => x + (k % 4 === 3 ? 0 : y), 0) / 192; }, id);
  const clip = phone.locator('.clip', { hasText: 'Plasma or' }), cell = regie.locator('#grid .cell[data-clip]', { hasText: 'Plasma or' });
  await expect(clip).toBeVisible({ timeout: 10_000 });
  await regie.locator('[data-tab="regie"]').click();
  await clip.click();                                                           // court : préparation seulement
  await expect(cell).toHaveClass(/staged/); await expect(cell).not.toHaveClass(/playing/); await expect(clip).toHaveClass(/staged/);
  await expect.poll(() => lum('prep'), { timeout: 8000 }).toBeGreaterThan(20); expect(await lum('sortie')).toBeLessThan(10);      // préparé, pas encore sur le mur
  await clip.click({ delay: 700 });                                             // long : sortie
  await expect(cell).toHaveClass(/playing/); await expect(clip).toHaveClass(/live/);
  await expect.poll(() => lum('sortie'), { timeout: 8000 }).toBeGreaterThan(20);
  await clip.click();                                                           // à l'antenne : éteint
  await expect(cell).not.toHaveClass(/playing/); await expect(clip).not.toHaveClass(/live/);
  await phone.locator('[data-tap="noir"]').click(); await expect(regie.locator('#mon-tag')).toHaveText('NOIR');
  await phone.locator('[data-tap="noir"]').click(); await expect(regie.locator('#mon-tag')).toHaveText('');
  await phone.locator('#lock').click(); await clip.click({ delay: 700 });       // verrouillé : rien ne part
  await phone.waitForTimeout(500); await expect(cell).not.toHaveClass(/playing/);
  await phone.locator('#lock').click({ delay: 700 });
  // Régie rechargée pendant le show : le téléphone se bloque, puis repart tout seul.
  await regie.evaluate(() => { globalThis.location.href = 'about:blank'; });
  await expect(phone.locator('body')).toHaveClass(/off/, { timeout: 8000 });
  await regie.evaluate(() => { globalThis.history.back(); });
  await expect(phone.locator('body')).not.toHaveClass(/off/, { timeout: 15_000 });
  await clip.click({ delay: 700 }); await expect(cell).toHaveClass(/playing/);
  // Première visite sans QR code : le code est demandé (sans message d'erreur), un code faux est refusé, le bon connecte.
  await phone.evaluate(() => { globalThis.localStorage.clear(); globalThis.history.replaceState(null, '', '/'); }); await phone.reload();
  await expect(phone.locator('#login')).toBeVisible(); await expect(phone.locator('#login-err')).toHaveText('');
  await phone.locator('#code').fill('AAAA AAAA'); await phone.locator('#code').press('Enter'); await expect(phone.locator('#login-err')).toContainText('refusé');
  await phone.locator('#code').fill(`${info.key.slice(0, 4)} ${info.key.slice(4)}`.toLowerCase()); await phone.locator('#code').press('Enter');
  await expect(phone.locator('#login')).toBeHidden(); await expect(phone.locator('body')).not.toHaveClass(/off/);
  expect(errors, 'erreurs JavaScript sur le téléphone').toEqual([]); expect(pageErrors, 'erreurs JavaScript dans la régie').toEqual([]);
});
