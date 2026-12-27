/* Régie : ce qui est sur le mur ne change jamais par surprise, et rien de ce qui a été fait n'est perdu.
 * Défauts trouvés par relecture dans la nuit du 25/12 (docs/registre-bugs.md, G1 à G13 et M1r à M12r). Chaque essai échouait avant la correction. */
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

let app, regie, root, pageErrors, reponse;
const pret = () => regie.waitForFunction(() => globalThis.localStorage.getItem('regieLed.prep') !== null && globalThis.document.querySelector('#grid .cell'), null, { timeout: 30_000 });

test.beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-led-regie-')); pageErrors = []; reponse = true;
  app = await electron.launch({ executablePath: executable(), env: { ...process.env, REGIE_LED_PROFILE: path.join(root, 'profil'), REGIE_LED_DIR: path.join(root, 'Régie LED') }, timeout: 60_000 });
  regie = await app.firstWindow();
  regie.on('pageerror', e => pageErrors.push(e.message));
  regie.on('dialog', d => (reponse ? d.accept() : d.dismiss()));
  await regie.waitForLoadState('domcontentloaded'); await pret();
});
test.afterEach(async () => {
  await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {});
  await app?.close().catch(() => {});
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  expect(pageErrors, 'erreurs JavaScript dans la régie').toEqual([]);
});

/** Show d'essai : deux zones, deux scènes, clips A à D dans la première, X dans la seconde. `plus` (texte) le complète avant l'enregistrement. */
async function charger({ prep = false, plus = '' } = {}) {
  await regie.evaluate(async ([prep, plus]) => {
    const M = await import('/js/model.js'), show = M.defaultShow();
    for (const id of Object.keys(show.clips)) delete show.clips[id];
    for (const row of Object.values(show.cells)) row.fill(null);
    const poser = (cells, l, col, name, type = 'gen', extra = {}) => { const c = M.newClip(type, { name, ...extra }); show.clips[c.id] = c; cells[l.id][col] = c.id; return c; };
    const [l0, l1, l2] = show.layers, z1 = show.slices[0], z2 = M.newSlice(show, 'Droite');
    z1.name = 'Gauche'; z1.src = { x: 0, y: 0, w: 960, h: 1080, rot: 0 }; z2.src = { x: 960, y: 0, w: 960, h: 1080, rot: 0 }; show.slices.push(z2);
    const A = poser(show.cells, l0, 0, 'Clip A'), B = poser(show.cells, l0, 1, 'Clip B'), C = poser(show.cells, l1, 0, 'Clip C'), D = poser(show.cells, l0, 2, 'Clip D');
    const sc2 = M.newScene(show); sc2.name = 'Scène 2'; show.scenes.push(sc2);
    const X = poser(sc2.cells, sc2.layers[0], 0, 'Clip X');
    const cue = (name, c, extra = {}) => ({ id: M.uid(), name, layers: { [l0.id]: c.id }, fade: 0, auto: 0, sceneId: show.sceneId, ...extra });
    if (plus) new Function('M', 'show', 'o', plus)(M, show, { l0, l1, l2, z1, z2, A, B, C, D, X, sc2, cue, poser });
    await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(show) });
    // La copie locale est réécrite à la fermeture de la page : on la vide au tout dernier moment.
    globalThis.addEventListener('pagehide', () => { globalThis.localStorage.clear(); globalThis.localStorage.setItem('regieLed.prep', prep ? '1' : '0'); });
  }, [prep, plus]);
  await regie.reload(); await pret(); await ecouter();
}
/** Dernier état envoyé aux sorties : c'est lui qui fait le mur. */
const ecouter = () => regie.evaluate(() => { const c = new globalThis.BroadcastChannel('regie-led'); c.onmessage = e => { if (e.data.t === 'state') globalThis.__etat = e.data; }; c.postMessage({ t: 'hello' }); });
const etat = f => regie.evaluate(async f => { if (!globalThis.__etat) await new Promise(r => setTimeout(r, 300)); const { show, live } = globalThis.__etat || {}; return new Function('show', 'live', 'return ' + f)(show, live); }, f);
const mur = () => etat('Object.values(live.layers).filter(L => L.clipId).map(L => show.clips[L.clipId]?.name || "DISPARU").sort()');
const cell = n => regie.locator('#grid .cell[data-clip]', { hasText: n });
const recharger = async () => { await regie.waitForTimeout(500); await regie.reload(); await pret(); await ecouter(); };
const touche = k => regie.keyboard.press(k);

test('G1 : régie rechargée pendant « Noir », le mur reste noir', async () => {
  await charger(); await cell('Clip A').click(); await expect.poll(mur).toEqual(['Clip A']);
  await touche('b'); await expect.poll(() => etat('live.blackout')).toBe(true);
  await recharger();
  expect(await etat('live.blackout'), 'noir gardé').toBe(true); expect(await mur()).toEqual(['Clip A']);
});

test('G2 : la suite automatique du conducteur survit à un rechargement', async () => {
  await charger({ plus: 'show.cues.push(o.cue("Un", o.A, { auto: 6 }), o.cue("Deux", o.B));' });
  await touche('Space'); await expect.poll(mur).toEqual(['Clip A']);
  await recharger();
  await expect.poll(mur, { timeout: 9000, message: 'la séquence suivante part à l’heure prévue' }).toEqual(['Clip B']);
});

test('G3 : une touche gardée enfoncée n’agit qu’une fois', async () => {
  await charger({ plus: 'show.cues.push(o.cue("Un", o.A), o.cue("Deux", o.B), o.cue("Trois", o.D));' });
  for (let i = 0; i < 4; i++) await regie.keyboard.down('Space'); await regie.keyboard.up('Space');
  await regie.waitForTimeout(200); expect(await mur(), 'une seule séquence avancée').toEqual(['Clip A']);
  for (let i = 0; i < 4; i++) await regie.keyboard.down('b'); await regie.keyboard.up('b');
  await regie.waitForTimeout(200); expect(await etat('live.blackout'), 'noir, sans clignoter').toBe(true);
});

test('G4 : les raccourcis marchent encore après un curseur, une liste ou une case', async () => {
  await charger({ plus: 'show.cues.push(o.cue("Un", o.A));' });
  await regie.locator('#grid .l-op').first().click();
  await touche('b'); await expect.poll(() => etat('live.blackout')).toBe(true);
  await regie.locator('#grid .l-op').first().click();
  await touche('Space'); await expect.poll(mur).toEqual(['Clip A']);
});

test('G6 : supprimer une zone suit dans toutes les scènes, les clips et les sorties', async () => {
  await charger({ plus: `o.l1.zone = o.z2.id; o.sc2.layers[0].zone = o.z2.id; o.A.zone = o.z2.id; o.A.frameZones = [o.z2.id];
    const s = M.newOutput(show, 'Droite'); s.mode = 'zone'; s.zoneId = o.z2.id; show.outputs.push(s);` });
  await regie.locator('#tabs [data-tab="mapping"]').click();
  await regie.locator('.zone-list li', { hasText: 'Droite' }).click(); await regie.locator('#map-side [data-act="del"]').click();
  await expect.poll(() => etat('show.slices.length')).toBe(1);
  expect(await etat(`JSON.stringify({ calques: show.scenes.flatMap(s => s.layers).filter(l => l.zone && !show.slices.some(z => z.id === l.zone)).length,
    clips: Object.values(show.clips).filter(c => (c.zone && c.zone !== 'all' && !show.slices.some(z => z.id === c.zone)) || (c.frameZones || []).some(i => i !== '-' && !show.slices.some(z => z.id === i))).length,
    sorties: show.outputs.filter(s => s.zoneId && !show.slices.some(z => z.id === s.zoneId)).length })`), 'plus rien ne vise la zone supprimée').toBe('{"calques":0,"clips":0,"sorties":0}');
});

test('G7 : retirer ou remplacer une case ne coupe pas le clip à l’antenne', async () => {
  await charger(); await cell('Clip A').click(); await expect.poll(mur).toEqual(['Clip A']);
  await cell('Clip A').hover(); await cell('Clip A').locator('.c-x').click(); await expect(cell('Clip A')).toHaveCount(0);
  await regie.waitForTimeout(200); expect(await mur(), 'il reste sur le mur').toEqual(['Clip A']);
  await cell('Clip B').click(); await expect.poll(mur).toEqual(['Clip B']);
});

test('G8 et G9 : supprimer une séquence garde la suite et la préparation', async () => {
  await charger({ plus: 'show.cues.push(o.cue("Un", o.A), o.cue("Deux", o.B), o.cue("Trois", o.D));' });
  await touche('Space'); await touche('Space'); await expect.poll(mur).toEqual(['Clip B']);
  await regie.locator('.cue', { hasText: 'Deux' }).click(); await regie.locator('#inspector [data-act="cue-del"]').click();
  await expect(regie.locator('.cue')).toHaveCount(2);
  await touche('Space'); await expect.poll(mur, { message: 'la suivante, pas la première' }).toEqual(['Clip D']);
});

test('G9 : la séquence préparée reste la même quand on en supprime une autre', async () => {
  await charger({ prep: true, plus: 'show.cues.push(o.cue("Un", o.A), o.cue("Deux", o.B), o.cue("Trois", o.D));' });
  await regie.locator('.cue', { hasText: 'Deux' }).locator('.cue-go').click(); await expect(regie.locator('.cue.staged')).toContainText('Deux');
  await regie.locator('.cue', { hasText: 'Un' }).click(); await regie.locator('#inspector [data-act="cue-del"]').click();
  await expect(regie.locator('.cue.staged')).toContainText('Deux');
});

test('G10 : « Remplacer par ce qui joue maintenant » change aussi la scène de la séquence', async () => {
  await charger({ plus: 'show.cues.push(o.cue("Un", o.A));' });
  await regie.locator('#scenebar [data-scene]', { hasText: 'Scène 2' }).click(); await cell('Clip X').click(); await expect.poll(mur).toEqual(['Clip X']);
  await regie.locator('.cue', { hasText: 'Un' }).click(); await regie.locator('#inspector [data-act="cue-update"]').click();
  await expect(regie.locator('.cue')).toContainText('Clip X'); await expect(regie.locator('.cue')).not.toContainText('Clip A');
});

test('G11 : « Envoyer » ne relance pas une vidéo mise en pause exprès', async () => {
  await charger({ prep: true });
  await cell('Clip A').click(); await touche('Enter'); await expect.poll(mur).toEqual(['Clip A']);
  await regie.waitForTimeout(300); await cell('Clip A').hover(); await cell('Clip A').locator('.c-pause').click();
  await expect.poll(() => etat('Object.values(live.layers).some(L => L.pausedAt)')).toBe(true);
  await cell('Clip C').click(); await touche('Enter'); await expect.poll(mur).toEqual(['Clip A', 'Clip C']);
  expect(await etat('Object.values(live.layers).filter(L => L.pausedAt).length'), 'toujours en pause').toBe(1);
});

test('G12 : une modification faite juste avant de fermer la régie n’est pas perdue', async () => {
  await charger();
  await Promise.all([regie.waitForEvent('load'), regie.evaluate(() => { globalThis.document.querySelector('[data-act="add-layer"]').click(); globalThis.setTimeout(() => globalThis.location.reload(), 20); })]);
  await pret(); await ecouter();
  expect(await etat('show.layers.length')).toBe(4);
});

test('G13 : « Assigner une touche » s’arrête quand on clique ailleurs', async () => {
  await charger({ plus: 'show.cues.push(o.cue("Un", o.A), o.cue("Deux", o.B));' });
  await cell('Clip C').click(); await regie.locator('#inspector [data-act="key-clip"]').click();
  await cell('Clip D').click(); await expect.poll(mur).toContain('Clip D');
  await touche('b'); await expect.poll(() => etat('live.blackout'), { message: 'B fait le noir, il n’est pas pris comme raccourci' }).toBe(true);
  expect(await etat('show.keys.length')).toBe(0);
});

test('M4r : pause d’une affiche à l’antenne depuis une autre scène', async () => {
  await charger({ plus: "const q = M.newClip('gen', { name: 'Affiche', zone: 'all' }); show.clips[q.id] = q; show.quick[0] = q.id;" });
  const place = regie.locator('#scenebar .qk[data-quick="0"]');
  await place.click({ position: { x: 20, y: 15 }, delay: 700 }); await expect.poll(mur).toEqual(['Affiche']);
  await regie.locator('#scenebar [data-scene]', { hasText: 'Scène 2' }).click();
  await place.hover(); await place.locator('[data-act="quick-edit"]').click();
  await regie.locator('#inspector [data-act="pause-toggle"]').click();
  await expect.poll(() => etat('Object.values(live.layers).some(L => L.pausedAt)')).toBe(true);
});

test('M7r : ouvrir un show pendant que le mur joue demande d’abord, et garde le noir', async () => {
  await charger(); await cell('Clip A').click(); await expect.poll(mur).toEqual(['Clip A']); await touche('b'); await expect.poll(() => etat('live.blackout')).toBe(true);
  const f = path.join(root, 'autre.json'); fs.writeFileSync(f, JSON.stringify(await regie.evaluate(async () => (await import('/js/model.js')).defaultShow())));
  reponse = false; await regie.locator('#import-input').setInputFiles(f); await regie.waitForTimeout(500);
  expect(await mur(), 'refusé : rien ne bouge').toEqual(['Clip A']);
  reponse = true; await regie.locator('#import-input').setInputFiles(f); await expect.poll(mur).toEqual([]);
  expect(await etat('live.blackout'), 'le noir reste').toBe(true);
});

test('M9r : une fenêtre de question bloque les raccourcis, sauf « Noir » ; Échap la ferme', async () => {
  await charger({ plus: 'show.cues.push(o.cue("Un", o.A));' });
  await regie.evaluate(() => globalThis.document.querySelector('[data-act="cond-ren"]').click()); await expect(regie.locator('.modal')).toBeVisible();
  await regie.evaluate(() => globalThis.document.activeElement?.blur());
  await touche('Space'); await regie.waitForTimeout(200); expect(await mur()).toEqual([]);
  await touche('b'); await expect.poll(() => etat('live.blackout')).toBe(true);
  await touche('Escape'); await expect(regie.locator('.modal')).toHaveCount(0);
});

test('M12r : supprimer une scène supprime ses raccourcis, et ses séquences ne vident pas le mur', async () => {
  await charger({ plus: `show.keys.push({ code: 'F7', action: 'col', target: '1', scene: o.sc2.id });
    show.cues.push({ id: M.uid(), name: 'Orpheline', layers: { [o.sc2.layers[0].id]: o.X.id }, fade: 0, auto: 0, sceneId: o.sc2.id });` });
  await regie.locator('#scenebar [data-scene]', { hasText: 'Scène 2' }).click(); await regie.locator('[data-act="scene-del"]').click();
  await expect(regie.locator('#scenebar [data-scene]')).toHaveCount(1);
  await recharger(); expect(await etat('show.keys.length'), 'le raccourci est parti avec sa scène').toBe(0);
  await cell('Clip B').click(); await expect.poll(mur).toEqual(['Clip B']);
  await touche('F7'); await touche('Space'); await regie.waitForTimeout(300);
  expect(await mur()).toEqual(['Clip B']);
});

/** Ouvre la sortie et compte les images qu'elle dessine. */
async function ouvrirSortie() {
  const [out] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.locator('#open-out').click()]); await out.waitForLoadState('domcontentloaded'); return out;
}
const sorties = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(w => /output\.html/.test(w.webContents.getURL())).length);

test('A8 : quitter puis « Annuler » avec la sortie ouverte, le mur ne s’éteint pas et le serveur répond pendant la question', async () => {
  await charger(); await ouvrirSortie(); await cell('Clip A').click(); await expect.poll(mur).toEqual(['Clip A']);
  await app.evaluate(({ dialog }) => { globalThis.__questions = 0; const attendre = () => { globalThis.__questions++; return new Promise(r => { globalThis.__repondre = v => r({ response: v }); }); };
    dialog.showMessageBox = attendre; dialog.showMessageBoxSync = () => { globalThis.__questions++; return 1; }; });
  await app.evaluate(({ app: a }) => { setTimeout(() => a.quit(), 0); });
  await expect.poll(() => app.evaluate(() => globalThis.__questions)).toBe(1);
  expect(await sorties(), 'pendant la question').toBe(1);
  expect(await regie.evaluate(() => fetch('/api/show').then(r => r.status)), 'le serveur répond').toBe(200);
  await app.evaluate(() => globalThis.__repondre?.(1)); await regie.waitForTimeout(500);
  expect(await sorties(), 'après « Annuler »').toBe(1); expect(await mur()).toEqual(['Clip A']);
});

test('S11 : page de sortie interrompue, elle est relancée et retrouve le mur', async () => {
  await charger(); const out = await ouvrirSortie(); await cell('Clip A').click(); await expect.poll(mur).toEqual(['Clip A']);
  expect(out.url()).toContain('output.html');
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find(w => /output\.html/.test(w.webContents.getURL())).webContents.forcefullyCrashRenderer(); });
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find(x => /output\.html/.test(x.webContents.getURL())); return w && !w.webContents.isCrashed() && !w.webContents.isLoading(); }), { timeout: 15_000 }).toBe(true);
});

/* ---- audit du 26/12 (docs/registre-bugs.md, D1 à D15 et I1 à I16) ---- */
const ouvrirScene = n => regie.locator('#scenebar [data-scene]', { hasText: n }).click();

test('I1 : place rapide d’une zone en direct pendant qu’une autre scène est ouverte, le reste du mur ne bouge pas', async () => {
  await charger({ plus: "const q = M.newClip('gen', { name: 'Affiche', zone: o.z1.id }); show.clips[q.id] = q; show.quick[0] = q.id;" });
  await cell('Clip A').click(); await expect.poll(mur).toEqual(['Clip A']); await ouvrirScene('Scène 2');
  await regie.locator('#scenebar .qk[data-quick="0"]').click({ position: { x: 20, y: 15 }, delay: 700 }); await expect.poll(mur).toEqual(['Affiche', 'Clip A']);
});

test('I2 : durée du compte à rebours retapée à l’antenne, le mur ne prend que le nombre fini', async () => {
  await charger({ plus: "const c = o.poser(show.cells, o.l2, 0, 'Chrono', 'text', { mode: 'countdown', cdMode: 'duree', cdMin: 10 });" });
  await cell('Chrono').click(); await expect.poll(mur).toEqual(['Chrono']); const duree = () => etat("Object.values(show.clips).find(c => c.name === 'Chrono').cdMin");
  const champ = regie.locator('#inspector [data-k="cdMin"]'); await champ.click(); await champ.press('ControlOrMeta+a'); await champ.press('Backspace'); await champ.press('1'); await regie.waitForTimeout(200);
  expect(await duree(), 'pendant la frappe').toBe(10); await champ.press('5'); await champ.press('Enter'); await expect.poll(duree).toBe(15);
  await champ.press('ControlOrMeta+a'); await champ.press('Backspace'); await champ.press('Tab'); await regie.waitForTimeout(200); expect(await duree(), 'champ vidé : rien ne change').toBe(15);
});

test('I3 : le champ disparaît pendant la frappe (suite automatique), la fin du mot n’éteint pas le mur', async () => {
  await charger({ plus: "show.cues.push(o.cue('Un', o.A, { auto: 3 }), { ...o.cue('Deux', o.B), sceneId: o.sc2.id, layers: { [o.sc2.layers[0].id]: o.X.id } });" });
  await touche('Space'); await expect.poll(mur).toEqual(['Clip A']); await cell('Clip A').click(); const nom = regie.locator('#inspector [data-k="name"]'); await nom.click();
  await regie.evaluate(() => { globalThis.__noirs = 0; new globalThis.BroadcastChannel('regie-led').addEventListener('message', e => { if (e.data.t === 'state' && e.data.live.blackout) globalThis.__noirs++; }); });
  for (let i = 0; i < 45; i++) { await regie.keyboard.press('b'); await regie.waitForTimeout(90); }
  expect(await mur()).toEqual(['Clip X']); expect(await regie.evaluate(() => globalThis.__noirs), 'B tapé dans un nom n’est pas « Noir »').toBe(0);
});

const diapo = "const d = o.poser(show.cells, o.l0, 3, 'Diapo', 'slideshow', { items: [{ type: 'image', src: '/media/essai-diapo.png' }], dur: 1, fade: 0, end: 'next' });";
const png = () => regie.evaluate(async () => { const c = new globalThis.OffscreenCanvas(8, 8); c.getContext('2d').fillRect(0, 0, 8, 8); await fetch('/api/media?name=essai-diapo.png', { method: 'POST', body: await c.convertToBlob() }); });
test('I4 et I8 : deux séquences de suite avec le même clip « enchaîner », puis une scène supprimée : le conducteur continue', async () => {
  await png(); await charger({ plus: diapo + "show.cues.push(o.cue('Un', d), { ...o.cue('Deux', d), layers: { [o.l0.id]: d.id, [o.l1.id]: o.C.id } }, { ...o.cue('Trois', o.A, { auto: 1 }), sceneId: 'partie', layers: { partie: o.A.id } }, o.cue('Quatre', o.B));" });
  await ouvrirSortie(); await touche('Space'); await expect.poll(mur, { timeout: 8000 }).toEqual(['Clip C', 'Diapo']);
  await expect.poll(mur, { timeout: 12_000, message: 'la chaîne ne s’arrête pas' }).toEqual(['Clip B', 'Clip C']);
});

test('I6 : la suite automatique ne touche pas à ce qui est préparé sur un autre calque', async () => {
  await charger({ prep: true, plus: "show.cues.push(o.cue('Un', o.A, { auto: 2 }), o.cue('Deux', o.B));" });
  await touche('Space'); await expect.poll(mur).toEqual(['Clip A']); await cell('Clip C').click(); await expect(cell('Clip C')).toHaveClass(/staged/);
  await expect.poll(mur, { timeout: 6000 }).toEqual(['Clip B']); await expect(cell('Clip C')).toHaveClass(/staged/);
  await touche('Enter'); await expect.poll(mur).toEqual(['Clip B', 'Clip C']);
});

test('I7 : compte à rebours remis à zéro, « Suivant » le démarre', async () => {
  await charger({ plus: "const c = o.poser(show.cells, o.l0, 3, 'Chrono', 'text', { mode: 'countdown', cdMode: 'duree', cdMin: 10 }); show.cues.push(o.cue('Un', c));" });
  await cell('Chrono').click(); await cell('Chrono').hover(); await cell('Chrono').locator('.c-restart').click(); await expect.poll(() => etat('Object.values(live.layers).some(L => L.pausedAt)')).toBe(true);
  await touche('Space'); await expect.poll(() => etat('Object.values(live.layers).some(L => L.pausedAt)')).toBe(false); expect(await mur()).toEqual(['Chrono']);
});

test('I11 et I12 : Mapping, une faute de frappe ne rétrécit pas la zone ; réduire la composition prévient d’abord', async () => {
  await charger(); await regie.locator('[data-tab="mapping"]').click(); await regie.locator('.zone-list li', { hasText: 'Droite' }).click();
  const src = () => etat("show.slices.find(z => z.name === 'Droite').src"), x = regie.locator('#map-side [data-f="src.x"]');
  await x.fill('1800'); await x.press('Enter'); await expect.poll(async () => (await src()).x).toBe(1800); await x.fill('180'); await x.press('Enter'); await expect.poll(async () => (await src()).x).toBe(180); expect((await src()).w).toBe(960);
  const comp = regie.locator('[data-res="comp.w"]').first(); if (await comp.count()) { reponse = false; await comp.fill('800'); await comp.press('Enter'); await regie.waitForTimeout(300); expect((await src()).w, 'refusé : rien ne change').toBe(960); expect(await comp.inputValue()).not.toBe('800'); }
});

test('D2 : le disque a été enregistré depuis par une autre régie, la vieille copie locale ne l’écrase pas', async () => {
  await charger(); await cell('Clip A').click();
  await regie.evaluate(async () => {
    const s = await (await fetch('/api/show')).json(); s.name = 'Soirée récente'; s.rev = 'autre-regie'; await fetch('/api/show', { method: 'PUT', body: JSON.stringify(s) });
    globalThis.addEventListener('pagehide', () => { const l = globalThis.localStorage, e = JSON.parse(l.getItem('regieLed.state')); e.show.name = 'Vieille copie'; l.setItem('regieLed.state', JSON.stringify(e)); l.setItem('regieLed.unsaved', 'vite'); l.setItem('regieLed.revs', '["ancien"]'); });
  });
  await recharger(); expect(await etat('show.name')).toBe('Soirée récente'); await regie.waitForTimeout(2500);
  expect(await regie.evaluate(async () => (await (await fetch('/api/show')).json()).name)).toBe('Soirée récente');
  const dir = path.join(root, 'Régie LED', 'data', 'backups'); expect(fs.readdirSync(dir).filter(f => f.startsWith('ecarte-')).map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).name)).toEqual(['Vieille copie']);
});

test('D8 : question « Redémarrer maintenant ? », les vidéos continuent d’être servies', async () => {
  await charger();
  await app.evaluate(({ dialog, Menu }) => {
    dialog.showMessageBoxSync = () => { globalThis.__bloque = true; return 1; }; dialog.showMessageBox = () => new Promise(r => { globalThis.__repondre = () => r({ response: 1 }); });
    const trouver = m => { for (const i of m.items) { if (/^Mode d.affichage/.test(i.label)) return i.submenu; const x = i.submenu && trouver(i.submenu); if (x) return x; } return null; };
    trouver(Menu.getApplicationMenu()).items.at(-1).click();
  });
  await expect.poll(() => app.evaluate(() => [!!globalThis.__bloque, !!globalThis.__repondre])).toEqual([false, true]); expect(await regie.evaluate(() => fetch('/api/show').then(r => r.status))).toBe(200); await app.evaluate(() => globalThis.__repondre());
});

/* ---- relecture de l'audit (26/12) ---- */
test('R1 : vingt-cinq enregistrements refusés puis relance, le travail récent est repris', async () => {
  await charger(); await regie.route('**/api/show', (r, q) => (q.method() === 'PUT' ? r.fulfill({ status: 500, body: '{"error":"disque plein"}' }) : r.continue()));
  await regie.evaluate(() => { const l = globalThis.localStorage; globalThis.addEventListener('pagehide', () => { const e = JSON.parse(l.getItem('regieLed.state')); e.show.name = 'Travail récent'; l.setItem('regieLed.state', JSON.stringify(e)); l.setItem('regieLed.unsaved', '1'); }); });
  await cell('Clip A').click(); await regie.locator('#inspector [data-k="name"]').fill('Clip Z'); await expect.poll(() => regie.evaluate(() => JSON.parse(globalThis.localStorage.getItem('regieLed.revs') || '[]').length), { timeout: 8000 }).toBeGreaterThan(1);
  await regie.evaluate(() => { globalThis.setTimeout = new Proxy(globalThis.setTimeout, { apply: (f, t, [g, ms, ...a]) => f(g, ms === 5000 ? 20 : ms, ...a) }); });
  await regie.waitForTimeout(6500); await recharger(); expect(await etat('show.name')).toBe('Travail récent'); await regie.unrouteAll();
});
test('R2 : nombre tapé dans Mapping puis zone tirée aussitôt ; Tab garde le curseur ; faute corrigée, composition rendue', async () => {
  await charger(); await regie.locator('[data-tab="mapping"]').click(); await regie.locator('.zone-list li', { hasText: 'Droite' }).click();
  const src = () => etat("show.slices.find(z => z.name === 'Droite').src"), f = k => regie.locator(`#map-side [data-f="src.${k}"]`);
  await f('w').fill('9600'); await f('w').press('Tab'); await regie.waitForTimeout(200); expect(await regie.evaluate(() => globalThis.document.activeElement?.dataset?.f)).toBe('src.h');
  await f('w').fill('960'); await f('w').press('Enter'); await expect.poll(() => etat('show.comp.w')).toBe(1920);
  await f('x').click(); await f('x').fill('900'); const b = await regie.locator('#st-in [data-id].z').last().boundingBox();
  await regie.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await regie.mouse.down(); await regie.mouse.move(b.x + b.width / 2 - 30, b.y + b.height / 2, { steps: 4 }); await regie.mouse.up(); await regie.waitForTimeout(200);
  const z = await etat('show.slices.map(z => [z.src.x, z.src.y, z.src.w, z.src.h])'); expect(z.flat().every(v => Number.isFinite(v)), JSON.stringify(z)).toBe(true); expect((await src()).x, 'la zone suit la souris du premier coup').toBeLessThan(900); expect((await src()).x).toBeGreaterThan(0);
  // Composition agrandie, puis occupée par une autre zone : elle n'est pas rétrécie sous elle.
  await f('w').fill('3840'); await f('w').press('Enter'); await regie.locator('.zone-list li', { hasText: 'Gauche' }).click(); await f('x').fill('2500'); await f('x').press('Enter');
  await regie.locator('.zone-list li', { hasText: 'Droite' }).click(); await f('w').fill('960'); await f('w').press('Enter'); await regie.waitForTimeout(200); expect(await etat('show.slices.every(z => z.src.x + z.src.w <= show.comp.w)')).toBe(true);
});
test('R3 : durée tapée puis clic sur un autre clip, la durée est gardée ; colonne directe, la séquence préparée est oubliée', async () => {
  await charger({ prep: true, plus: "const c = o.poser(show.cells, o.l2, 0, 'Chrono', 'text', { mode: 'countdown', cdMode: 'duree', cdMin: 10 }); show.cues.push(o.cue('Un', o.A), o.cue('Deux', o.B, { auto: 1 }), o.cue('Trois', o.D));" });
  await cell('Chrono').click(); await regie.locator('#inspector [data-k="cdMin"]').fill('15'); await cell('Clip A').click(); await expect.poll(() => etat("Object.values(show.clips).find(c => c.name === 'Chrono').cdMin")).toBe(15);
  await regie.locator('.cue-go').nth(1).click(); await regie.locator('#grid .g-col[data-col="2"]').click({ modifiers: ['Shift'] }); await expect.poll(mur).toEqual(['Clip D']);
  await cell('Clip C').click(); await touche('Enter'); await regie.waitForTimeout(1800); expect(await etat('live.cue'), 'la séquence préparée avant ne part pas').toBe(-1); expect(await mur()).toContain('Clip C');
});
test('R4 : une séquence d’une autre scène part pendant une saisie, rien d’inachevé n’est appliqué', async () => {
  await charger({ plus: "const c = o.poser(show.cells, o.l0, 3, 'Chrono', 'text', { mode: 'countdown', cdMode: 'duree', cdMin: 10 }); show.cues.push(o.cue('Un', c, { auto: 3 }), { ...o.cue('Deux', o.B), sceneId: o.sc2.id, layers: { [o.sc2.layers[0].id]: o.X.id } });" });
  await touche('Space'); await expect.poll(mur).toEqual(['Chrono']); await cell('Chrono').click(); const f = regie.locator('#inspector [data-k="cdMin"]'); await f.click(); await f.press('ControlOrMeta+a'); await f.press('2');
  await expect.poll(mur, { timeout: 6000 }).toEqual(['Clip X']); expect(await etat("Object.values(show.clips).find(c => c.name === 'Chrono').cdMin")).toBe(10);
});
test('R5 : les réponses du serveur local sont toujours lues (sinon elles restent en mémoire)', async () => {
  await app.context().addInitScript(() => { const f = globalThis.fetch; globalThis.__rep = []; globalThis.fetch = async (...a) => { const r = await f(...a); if (/\/api\//.test(r.url) && r.body) globalThis.__rep.push([r, performance.now()]); return r; }; });
  await charger(); const [out] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.locator('#open-out').click()]);
  await cell('Clip A').click(); await regie.locator('#inspector [data-k="name"]').fill('Clip Z'); await regie.waitForTimeout(8000);
  for (const w of [regie, out]) {
    const l = await w.evaluate(() => globalThis.__rep.filter(([, t]) => performance.now() - t > 500).map(([r]) => [new URL(r.url).pathname, r.bodyUsed]));
    expect(l.some(([u]) => u === '/api/diag'), 'l’essai a bien vu passer des envois').toBe(true); expect(l.filter(([, lue]) => !lue)).toEqual([]);
  }
});
