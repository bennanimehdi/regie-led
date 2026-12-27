/* Scènes lourdes, sur l'APPLICATION EMPAQUETÉE : la régie ne redécode pas les vidéos du mur (aperçu « miroir »), une vidéo qui n'est
 * plus affichée s'arrête tout de suite, et chaque calque est dessiné dans le seul rectangle de sa zone sans rien perdre de l'image.
 * Le grand banc d'essai (30 vidéos 4K, passages de scènes au hasard) se lance à la main : voir docs/banc-essai.md. */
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

let app, regie, root, errors, leger;
// Les machines de GitHub n'ont pas de carte graphique (« Microsoft Basic Render Driver ») : quatre sorties 1080p et des 4K y tombent à
// 4 images/s, dans la bêta 23 comme après. Mêmes vérifications, avec des images neuf fois plus petites. En local : taille réelle.
// La fluidité ne se juge pas là : elle se mesure avec scripts/banc*.mjs.
const LEGERS = /^(plusieurs sorties|beaucoup de vidéos|écran retour)/;
test.beforeEach(async ({ browserName: _ }, info) => {
  leger = !!process.env.CI && LEGERS.test(info.title); if (process.env.CI) info.setTimeout(240_000);
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-led-e2e-')); errors = [];
  const media = path.join(root, 'Régie LED', 'media'); fs.mkdirSync(media, { recursive: true });
  // Deux vidéos 4K légères : haut rouge / bas bleu, haut vert / bas jaune (une image retournée se voit tout de suite).
  for (const [n, a, b] of [['a', 'red', 'blue'], ['b', 'lime', 'yellow']])
    execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=${a}:size=${leger ? '640x360' : '3840x2160'}:rate=10`, '-t', '4', '-vf', `drawbox=x=0:y=ih/2:w=iw:h=ih/2:color=${b}:t=fill`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(media, n + '.mp4')]);
  app = await electron.launch({ executablePath: executable(), env: { ...process.env, REGIE_LED_PROFILE: path.join(root, 'profil'), REGIE_LED_DIR: path.join(root, 'Régie LED') }, timeout: 60_000 });
  regie = await app.firstWindow(); regie.on('pageerror', e => errors.push(e.message));
  // Mode direct posé au chargement de la page : réglé plus tard, la fin du démarrage de la régie pouvait remettre « Préparation ».
  await regie.addInitScript(() => { try { globalThis.localStorage.setItem('regieLed.prep', '0'); } catch { /* about:blank */ } });
  await expect(regie.locator('#grid')).toBeVisible({ timeout: 20_000 });
});
test.afterEach(async () => {
  await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {});
  await app?.close().catch(() => {});
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

/** Show d'essai : calques[i] = [vidéos des colonnes, zone ?]. */
const load = (zones, layers) => regie.evaluate(async ([zones, layers, k]) => {
  const M = await import('/js/model.js'), show = M.defaultShow();
  show.comp = { w: 1920 * k, h: 1080 * k }; show.output = { w: 1920 * k, h: 1080 * k }; show.clips = {}; show.files = ['a.mp4', 'b.mp4'];
  show.slices = zones.map((z, i) => { const s = M.newSlice(show, 'Z' + i); const { quad, poly, shape, ...src } = z; for (const n of ['x', 'y', 'w', 'h']) src[n] *= k; s.src = src; s.shape = shape || 'rect'; if (quad) s.quad = quad; if (poly) s.poly = poly; return s; });
  show.layers = layers.map(([, zi], i) => ({ ...M.newLayer('C' + i), fade: 0.3, ...(zi != null ? { zone: show.slices[zi].id } : {}) }));
  show.cells = {}; show.cols = 2;
  layers.forEach(([vids], i) => { show.cells[show.layers[i].id] = vids.map(v => { const c = M.newClip('video', { name: v, src: `/media/${v}.mp4`, fit: 'stretch' }); show.clips[c.id] = c; return c.id; }); });
  Object.assign(show.scenes[0], { layers: show.layers, cells: show.cells, cols: 2 }); show.scenes.length = 1; show.sceneId = show.scenes[0].id;
  await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(M.normalizeShow(show)) });
  globalThis.localStorage.clear(); globalThis.localStorage.setItem('regieLed.prep', '0');
}, [zones, layers, leger ? 1 / 3 : 1]);
/** Machine GitHub : chaque sortie dessine toute sa fenêtre avec le processeur ; petites fenêtres, sinon plus rien ne répond. */
const petite = async () => {
  if (leger) await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => { if (!/output\.html/.test(w.webContents.getURL())) return; w.setFullScreen(false); w.setBounds({ x: 0, y: 0, width: 480, height: 270 }); }));
};
const openOut = async () => {
  const [out] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.locator('#open-out').click()]);
  out.on('pageerror', e => errors.push('sortie : ' + e.message));
  await out.waitForFunction(() => globalThis.__eng?.show); await petite(); return out;
};
const column = n => regie.locator(`#grid .g-col[data-col="${n}"]`).click();
/** Couleur d'un point de l'aperçu « Sortie » de la régie (0..1 depuis le haut). */
const preview = y => regie.evaluate(y => new Promise(ok => globalThis.requestAnimationFrame(() => {
  const s = globalThis.document.querySelector('#preview'), c = new globalThis.OffscreenCanvas(1, 1).getContext('2d'); c.drawImage(s, s.width / 2, s.height * y, 1, 1, 0, 0, 1, 1);
  ok([...c.getImageData(0, 0, 1, 1).data.slice(0, 3)].map(v => (v > 128 ? 1 : 0)).join(''));
})), y);

test('scène lourde : la régie montre l’image du mur sans relire les vidéos ; l’ancienne vidéo s’arrête aussitôt @critical', async () => {
  await load([], [[['a', 'b']], [['b', 'a']]]);                                 // deux 4K différentes à la fois (le calque du haut couvre tout)
  await regie.addInitScript(() => { const s = globalThis.__vids = new Set(), p = globalThis.HTMLMediaElement.prototype, play = p.play; p.play = function () { s.add(this); return play.call(this); }; });
  await regie.reload(); await expect(regie.locator('#grid .cell[data-clip]').first()).toBeVisible();
  const out = await openOut();
  await column(0);
  const playing = () => regie.evaluate(() => [...globalThis.__vids].filter(v => v.src && !v.paused).length);
  // Elles ont d'abord démarré (premier lancement), puis se sont toutes figées : le miroir a pris le relais.
  await expect.poll(async () => [await regie.evaluate(() => globalThis.__vids.size), await playing()].join(), { timeout: 15_000 }).toMatch(/^[2-9],0$/);
  await expect.poll(() => out.evaluate(() => [...globalThis.__eng.sources.values()].filter(e => e.src.ready && !e.src.v.paused).length), { timeout: 15_000 }).toBe(1);      // celle du dessous, entièrement cachée, n'est plus décodée
  await expect.poll(() => preview(0.25), { timeout: 10_000 }).toBe('010'); expect(await preview(0.75)).toBe('110');         // à l'endroit
  await column(1);                                                              // la régie ne peut le montrer que grâce au mur : ses vidéos sont figées
  await expect.poll(() => preview(0.25), { timeout: 10_000 }).toBe('100'); expect(await preview(0.75)).toBe('001');
  expect(await playing()).toBe(0);
  // Dans la sortie : une vidéo que plus aucun calque n'affiche s'arrête en 0,1 s, bien avant d'être libérée (1,5 s).
  const late = await out.evaluate(async () => {
    const e = globalThis.__eng; let worst = 0;
    for (let i = 0; i < 40; i++) { for (const [id, s] of e.sources) if (!s.src.v.paused && !e.usersOf(id).length && e.stamp - s.stamp > 3) worst = Math.max(worst, Date.now() - s.used); await new Promise(k => globalThis.requestAnimationFrame(k)); }
    return worst;
  });
  expect(late).toBeLessThan(400);
  // Sortie fermée : la régie reprend son propre calcul (sauf sur une machine qui rame : ses aperçus restent figés, et elle l'affiche).
  await out.close(); await expect.poll(async () => await playing() === 2 || await regie.evaluate(() => globalThis.document.body.classList.contains('apercus-figes')), { timeout: 15_000 }).toBe(true);
  if (!process.env.CI) expect(await playing()).toBe(2);
  expect(errors).toEqual([]);
});

test('dessin limité à la zone : même image, au pixel près, pour toutes les formes @critical', async () => {
  const zones = [{ x: 20, y: 20, w: 300, h: 200 }, { x: 400, y: 30, w: 300, h: 300, rot: 45, shape: 'carre' }, { x: 800, y: 40, w: 260, h: 260, shape: 'losange' }, { x: 1150, y: 40, w: 300, h: 260, shape: 'cercle' },
    { x: 1550, y: -60, w: 500, h: 300, rot: 20, shape: 'triangle' }, { x: 60, y: 450, w: 400, h: 260, shape: 'hexagone', rot: -30 }, { x: 600, y: 450, w: 300, h: 260, quad: [[600, 450], [1000, 500], [900, 800], [520, 700]] },
    { x: 1150, y: 450, w: 400, h: 300, shape: 'libre', poly: [[0.1, 0], [0.9, 0.2], [1, 1], [0, 0.8]] }];
  await load(zones, [[['a', 'b']], ...zones.map((_, i) => [['b', 'a'], i])]);
  await regie.reload(); await expect(regie.locator('#grid .cell[data-clip]').first()).toBeVisible();
  const out = await openOut(); await column(0);
  await expect.poll(() => out.evaluate(() => Object.values(globalThis.__eng.rt).length === 9 && Object.values(globalThis.__eng.rt).every(r => r.cur && r.started && !r.prev)), { timeout: 20_000 }).toBe(true);
  await out.waitForTimeout(600);
  const r = await out.evaluate(() => {
    const e = globalThis.__eng, gl = e.gl, shot = () => { e.frame(); const d = new Uint8Array(e.cw * e.ch * 4); gl.bindFramebuffer(gl.FRAMEBUFFER, e.compT.fbo); gl.readPixels(0, 0, e.cw, e.ch, gl.RGBA, gl.UNSIGNED_BYTE, d); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return d; };
    const res = {}, L = e.layers().filter(l => l.zone);
    for (const mode of ['normal', 'add', 'multiply', 'opaque']) {
      for (const l of L) { l.blend = mode === 'opaque' ? 'normal' : mode; l.opaque = mode === 'opaque'; l.opacity = 0.7; }
      const a = shot(), f = e.boxOf; e.boxOf = () => null; const b = shot(); delete e.boxOf; if (e.boxOf !== f) throw new Error('boxOf');
      let diff = 0, vus = 0; for (let i = 0; i < a.length; i++) { if (Math.abs(a[i] - b[i]) > 2) diff++; if (a[i]) vus++; } res[mode] = [diff, vus > 1e6];
    }
    return res;
  });
  expect(r).toEqual({ normal: [0, true], add: [0, true], multiply: [0, true], opaque: [0, true] });
  expect(errors).toEqual([]);
});

test('un message affiché par-dessus la grille n’empêche pas de lancer un clip', async () => {
  await load([], [[['a', 'b']]]); await regie.reload();
  const cell = regie.locator('#grid .cell[data-clip]').first(); await expect(cell).toBeVisible();
  const b = await cell.boundingBox();
  await regie.evaluate(b => { const t = globalThis.document.querySelector('#toast'); t.textContent = '⚠ Santé : essai'; t.className = 'toast err'; t.hidden = false; t.style.cssText = `position:fixed;left:${b.x}px;top:${b.y}px;width:${b.width}px;height:${b.height}px;transform:none`; }, b);
  await cell.click({ position: { x: 20, y: 20 }, timeout: 3000 }); await expect(cell).toHaveClass(/playing/);
});

test('écran retour : la vidéo de repos joue sans être relancée à chaque image', async () => {
  await load([], [[['a', 'b']]]);
  await regie.evaluate(async () => {
    const M = await import('/js/model.js'), j = await (await fetch('/api/show')).json(), s = M.normalizeShow(j.show || j);
    s.outputs.push({ ...structuredClone(s.outputs[0]), id: 'ret', name: 'Retour', mode: 'retour', hidden: [], idle: { type: 'video', src: '/media/b.mp4', name: 'b' } });
    await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(M.normalizeShow(s)) });
    globalThis.localStorage.clear();
  });
  await regie.reload(); await expect(regie.locator('#grid .cell[data-clip]').first()).toBeVisible();
  const [w] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.evaluate(() => { globalThis.open('/output.html?out=ret', 'ret'); })]);
  await w.waitForFunction(() => [...(globalThis.__eng?.sources.values() || [])].some(e => e.src.v && e.src.ready), null, { timeout: 20_000 });
  const r = await w.evaluate(async () => { const v = [...globalThis.__eng.sources.values()].find(e => e.src.v).src.v; let seeks = 0, pauses = 0; v.addEventListener('seeking', () => { seeks++; }); v.addEventListener('pause', () => { pauses++; }); await new Promise(k => setTimeout(k, 2000)); return { seeks, pauses, joue: !v.paused }; });
  expect(r.pauses).toBe(0); expect(r.seeks).toBeLessThan(3); expect(r.joue).toBe(true);
});

const charges = [];      // diagnostic : CHARGE=n, n programmes qui calculent sans arrêt à côté (antivirus, mise à jour)
test.beforeAll(async () => { const { spawn } = await import('node:child_process'); for (let i = 0; i < +(process.env.CHARGE || 0); i++) charges.push(spawn('node', ['-e', 'const f = Date.now() + 900000; while (Date.now() < f);'], { stdio: 'ignore' })); });
test.afterAll(() => { for (const p of charges) p.kill(); });
test('plusieurs sorties : chacune ne lit que ses vidéos ; calque remontré calé ; vignettes justes ; chrono relancé aussi sur le retour @critical', async () => {
  await load([{ x: 0, y: 0, w: 900, h: 500 }, { x: 900, y: 0, w: 900, h: 500 }], [[['a', 'b'], 0], [['b', 'a'], 1]]);      // zones bord à bord
  const ids = await regie.evaluate(async () => {
    const M = await import('/js/model.js'), j = await (await fetch('/api/show')).json(), s = j.show || j, o = (id, x) => ({ ...M.newOutput(s, id), id, ...x });
    const l = { ...M.newLayer('Chrono') }, t = M.newClip('text', { name: 'Chrono', mode: 'countdown', retour: true }); s.clips[t.id] = t; s.layers.push(l); s.cells[l.id] = [t.id, null];
    Object.assign(s.scenes[0], { layers: s.layers, cells: s.cells });
    s.outputs.push(o('zone', { mode: 'zone', zoneId: s.slices[0].id }), o('salle', { hidden: [s.layers[0].id] }), o('retour', { mode: 'retour' }));
    await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(M.normalizeShow(s)) }); globalThis.localStorage.clear();
    return { l0: s.layers[0].id, chrono: l.id, t: t.id };
  });
  await regie.reload(); await expect(regie.locator('#grid .cell[data-clip]').first()).toBeVisible();
  const W = { main: await openOut() };
  for (const id of ['zone', 'salle', 'retour']) { [W[id]] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.evaluate(i => { globalThis.open('output.html?out=' + i); }, id)]); await W[id].waitForFunction(() => globalThis.__eng?.show); await petite(); }
  for (const w of Object.values(W)) await w.evaluate(() => { const e = globalThis.__eng, L = globalThis.__notes = [], w = x => { L.push([Date.now(), x]); if (L.length > 150) L.shift(); }, n = e.note; e.note = (...a) => { w(a.join(' ')); return n?.apply(e, a); };
  const t = globalThis.setInterval(() => { const s = [...e.sources.values()].find(x => x.src.v)?.src; if (!s) return; globalThis.clearInterval(t); const P = Object.getPrototypeOf(s), k = P.seekLate; P.seekLate = function (x) { const a = this.v.currentTime; k.call(this, x); w(`${this.clip?.name} déplacée de ${a.toFixed(2)} à ${this.v.currentTime.toFixed(2)} s, départ dans ${this.meetAt ? Math.round(this.meetAt - performance.now()) : 0} ms, chargement connu ${Math.round(e.loadMs || 0)} ms`); }; }, 50); });      // journal interne : dit pourquoi un écart est resté
  // Surveillance sans aucune lecture d'image : un trou noté ici vient de l'application ou de l'ordinateur, pas de l'essai (lire() attend la carte graphique).
  for (const w of Object.values(W)) await w.evaluate(() => { let l = performance.now(); const f = () => { const n = performance.now(); if (n - l > 700) { const t = Date.now(); globalThis.setTimeout(() => { const lu = globalThis.__notes.some(([d, x]) => /^lecture/.test(x) && Math.abs(d - t) < n - l + 200); globalThis.__notes.push([t, `TROU de ${Math.round(n - l)} ms sans image${lu ? ' (relecture par l\'essai)' : ''}`]); if (!lu) (globalThis.__trous ||= []).push(Math.round(n - l)); }, 0); } l = n; globalThis.requestAnimationFrame(f); }; globalThis.requestAnimationFrame(f); });
  if (process.env.PLANCHER) for (const w of Object.values(W)) await w.evaluate(p => { const e = globalThis.__eng; let v = 0; Object.defineProperty(e, 'loadMs', { get: () => Math.max(v, p / 1.25), set: x => { v = x; } }); }, +process.env.PLANCHER);      // diagnostic : préparation minimale (ms) d'une vidéo ouverte en cours de route
  for (const k of (process.env.SANS || '').split(',').filter(Boolean)) for (const w of Object.values(W)) await w.evaluate(k => { globalThis.__eng[k] = false; }, k);      // diagnostic : SANS=gated (file d'ouverture), SANS=quickNudge (relance rapide)
  const reads = id => W[id].evaluate(() => [...globalThis.__eng.sources.values()].filter(e => e.src.v && e.src.ready && !e.src.v.paused).map(e => e.src.clip.name).sort().join());
  await column(0);
  for (const [id, want] of [['main', 'a,b'], ['zone', 'a'], ['salle', 'b'], ['retour', '']]) await expect.poll(() => reads(id), { timeout: 15_000, message: id }).toBe(want);
  await regie.waitForTimeout(+(process.env.RETARD || 0));      // diagnostic : change l'endroit de la boucle où la colonne suivante s'ouvre (900 = juste avant la fin, HP chargé)
  await column(1);
  for (const [id, want] of [['main', 'a,b'], ['zone', 'b'], ['salle', 'a']]) await expect.poll(() => reads(id), { timeout: 15_000, message: id }).toBe(want);
  // Calque masqué puis remontré : sa vidéo repart au même endroit que sur le mur (boucle de 4 s).
  await W.salle.evaluate(() => { globalThis.__eng.hideLayers = new Set(); }); await expect.poll(() => reads('salle'), { timeout: 10_000 }).toBe('a,b').catch(async e => { throw new Error(e.message + '\nétat : ' + await W.salle.evaluate(() => { const e = globalThis.__eng, n = Date.now(); return JSON.stringify({ perdu: e.lost, porte: [e.gate.rounds.length, e.gate.pending(n)], v: [...e.sources.values()].map(({ src }) => [src.clip.name, src.v?.readyState, src.v?.error?.code, src.v?.paused, src.v?.seeking, src.v?.currentTime, ['ready', 'failed', 'waiting', 'opened', 'idle', 'stilled', 'covered', 'renew', 'stale'].filter(p => src[p]).join('+')]) }); })); }); await W.salle.waitForTimeout(1500);
  const at = id => W[id].evaluate(l => { const e = globalThis.__eng, v = e.sources.get(e.rt[l].cur.sid).src.v; return (v.currentTime - Date.now() / 1000) % 4; }, ids.l0);
  const gap = Math.abs(await at('main') - await at('salle')) % 4; console.log('ECART', Math.min(gap, 4 - gap).toFixed(3), 'charge ' + (process.env.CHARGE || 0), JSON.stringify(await Promise.all(['main', 'salle'].map(id => W[id].evaluate(() => (globalThis.__notes || []).filter(([, x]) => /allégé|rejoint|recalée|déplacée/.test(x)).map(([t, x]) => ((t - Date.now()) / 1000).toFixed(1) + ' ' + x))))));
  if (Math.min(gap, 4 - gap) > 0.3) for (const id of ['main', 'salle']) console.log(id, await W[id].evaluate(() => (globalThis.__notes || []).slice(-25).map(([t, x]) => `-${((Date.now() - t) / 1000).toFixed(1)} s ${x}`).join(' | '))); console.log('écart entre les deux sorties (s) :', Math.min(gap, 4 - gap).toFixed(2)); expect(Math.min(gap, 4 - gap)).toBeLessThan(leger ? 1 : 0.5);      // sans carte graphique, chaque bouclage prend du retard
  // Vignette « salle » de l'onglet Outputs : le calque masqué n'y apparaît pas, même quand la régie reçoit l'image du mur.
  await regie.locator('[data-tab="outputs"]').first().click(); await regie.waitForTimeout(1500);
  const seen = await regie.evaluate(() => new Promise(ok => globalThis.requestAnimationFrame(() => { const p = i => { const c = globalThis.document.querySelector(`canvas[data-outcv="${i}"]`), x = new globalThis.OffscreenCanvas(1, 1).getContext('2d'); x.drawImage(c, c.width * 0.2, c.height * 0.1, 1, 1, 0, 0, 1, 1); return Math.max(...x.getImageData(0, 0, 1, 1).data.slice(0, 3)) > 60; }; ok([p('main'), p('salle')]); })));
  expect(seen).toEqual([true, false]);
  // Compte à rebours relancé : même départ sur le mur et sur l'écran retour.
  await regie.locator('[data-tab="regie"]').first().click(); await column(0);
  const t0 = id => W[id].evaluate(([l, c]) => { const e = globalThis.__eng, p = e.retourPick({ id: 'x' }); return p.timer?.id === c ? p.timer.t0 - e.live.layers[l].t0 : 'absent'; }, [ids.chrono, ids.t]);
  await expect.poll(() => t0('retour')).toBe(0); await regie.waitForTimeout(700); await column(0); await regie.waitForTimeout(500);
  expect(await t0('retour')).toBe(0);
  // « Noir » : toutes les sorties s'éteignent, l'écran retour et son chrono aussi ; puis tout revient et le chrono n'a pas bougé.
  // Huit images de suite, la plus claire : une sortie allégée ne dessine pas à chaque rafraîchissement, et entre deux dessins le canvas se relit vide (HP à 15 : faux noir). Pour le noir, c'est plus sévère.
  // Fenêtre qui ne reçoit plus aucune image (HP, 26/12 : écran retour muet 10 s) : l'échec dit laquelle, et dans quel état sont les autres.
  const etatFenetre = id => Promise.race([W[id].evaluate(async () => {
    const e = globalThis.__eng, t = performance.now(); let n = 0; const f = () => { n++; globalThis.requestAnimationFrame(f); }; globalThis.requestAnimationFrame(f); await new Promise(ok => globalThis.setTimeout(ok, 1000));
    return { images_1s: n, attente_ms: Math.round(performance.now() - t), visible: globalThis.document.visibilityState, focus: globalThis.document.hasFocus(), perdu: e.lost, contexte: e.gl.isContextLost(), construit: e.rebuilt, taille: [e.canvas.width, e.canvas.height], sources: [...e.sources.values()].map(({ src: s }) => [s.clip?.name, s.v?.readyState, s.v?.paused, s.v?.seeking]), journal: (globalThis.__notes || []).filter(x => Date.now() - x[0] < 15000).map(([t, x]) => `-${((Date.now() - t) / 1000).toFixed(1)} s ${x}`) };
  }), new Promise(ok => setTimeout(() => ok('page bloquée : ne répond plus du tout'), 4000))]).catch(e => e.message.slice(0, 160));
  const constat = async id => {
    const x = {}; for (const k of [id, ...Object.keys(W).filter(k => k !== id)]) x[k] = await etatFenetre(k);
    x.fenetres = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => [w.webContents.getURL().replace(/^.*\//, ''), w.isVisible(), w.isMinimized(), w.isFocused(), w.isFullScreen(), JSON.stringify(w.getBounds())]));
    x.processus = await app.evaluate(({ app: a }) => a.getAppMetrics().map(m => [m.type, m.pid, Math.round(m.cpu.percentCPUUsage), Math.round((m.memory.privateBytes || m.memory.workingSetSize) / 1024)])); return JSON.stringify(x);
  };
  const lit = async id => { const t = setTimeout(async () => console.log(`⚠ ${id} : aucune image depuis 5 s · état : ${await constat(id)}`), 5000); try { return await lire(id); } finally { clearTimeout(t); } };
  const lire = id => W[id].evaluate(async () => { const c = globalThis.__eng.canvas, x = new globalThis.OffscreenCanvas(160, 90).getContext('2d'); let m = 0; for (let k = 0; k < 8; k++) { const t0 = performance.now(); await new Promise(ok => globalThis.requestAnimationFrame(ok)); const t1 = performance.now(); x.drawImage(c, 0, 0, 160, 90); m = Math.max(m, ...x.getImageData(0, 0, 160, 90).data.filter((_, i) => i % 4 < 3)); const t2 = performance.now(); if (t2 - t0 > 300) globalThis.__notes?.push([Date.now(), `lecture ${k + 1} : ${Math.round(t1 - t0)} ms pour recevoir l'image, ${Math.round(t2 - t1)} ms pour la relire`]); if (m > 40) break; } return m > 40; });      // allumée dès la première image claire : relire attend la carte graphique, 2 à 4 s par image sur le HP (l'essai bloquait lui-même la fenêtre)
  const all = v => Promise.all(Object.keys(W).map(id => expect.poll(() => lit(id), { timeout: 10_000, message: id }).toBe(v)));
  await all(true); await regie.locator('#blackout').click(); await all(false);
  // Pendant le noir, une seule sortie rallumée (menu ▾), les autres restent éteintes ; l'onglet Outputs le montre et peut l'inverser.
  const state = async want => { for (const [id, v] of Object.entries(want)) await expect.poll(() => lit(id), { timeout: 10_000, message: id }).toBe(v); };
  await regie.locator('#blackout-more').click(); await regie.locator('#dark-menu [data-dark="retour"]').click();
  await state({ retour: true, main: false, zone: false, salle: false }); await expect(regie.locator('#blackout')).toHaveClass(/part/);
  await regie.locator('[data-tab="outputs"]').first().click();
  const card = id => regie.evaluate(i => new Promise(ok => globalThis.requestAnimationFrame(() => { const c = globalThis.document.querySelector(`canvas[data-outcv="${i}"]`), x = new globalThis.OffscreenCanvas(160, 90).getContext('2d'); x.drawImage(c, 0, 0, 160, 90); ok(Math.max(...x.getImageData(0, 0, 160, 90).data.filter((_, k) => k % 4 < 3)) > 40); })), id);
  await expect.poll(async () => [await card('main'), await card('retour')].join()).toBe('false,true');
  if (process.env.PHOTO) { await regie.locator('#blackout-more').click(); await regie.screenshot({ path: process.env.PHOTO }); await regie.locator('#blackout-more').click(); }
  await regie.locator('[data-act="out-dark"][data-out="main"]').click(); await state({ main: true, retour: true, zone: false, salle: false });
  await regie.locator('[data-tab="regie"]').first().click();
  await regie.locator('#blackout').click(); await all(true); expect(await t0('retour')).toBe(0);      // « Noir » remet tout ensemble
  await regie.locator('#blackout-more').click(); await regie.locator('#dark-menu [data-dark="salle"]').click(); await state({ salle: false, main: true, zone: true, retour: true });
  await regie.locator('#blackout').click(); await all(false); await regie.locator('#blackout').click(); await all(true);
  expect(errors).toEqual([]);
  console.log('fenêtres sans image plus de 0,7 s, hors relecture par l\'essai (ms) :', JSON.stringify(Object.fromEntries(await Promise.all(Object.entries(W).map(async ([id, w]) => [id, await w.evaluate(() => globalThis.__trous || [])])))));
});

test('serveur local : pas de limite de 6 connexions (une vidéo attendait jusqu’à 10 s sa place)', async () => {
  expect(await app.evaluate(({ app }) => app.commandLine.getSwitchValue('ignore-connections-limit'))).toContain('localhost');
});

test('mur très large : les noms des zones gardent leur petite taille sur l’aperçu dès l’ouverture', async () => {
  await load([{ x: 60, y: 40, w: 400, h: 900 }, { x: 900, y: 40, w: 900, h: 900 }], [[['a', 'b'], 0]]);
  await regie.evaluate(async () => { const j = await (await fetch('/api/show')).json(), s = j.show || j; s.comp = { w: 3840, h: 1080 }; s.output = { w: 3840, h: 1080 }; await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s) }); globalThis.localStorage.clear(); globalThis.localStorage.setItem('regieLed.prep', '0'); });
  await regie.reload(); await expect(regie.locator('.mon-ov .zo-l').first()).toBeAttached(); await regie.waitForTimeout(1500);
  expect(await regie.evaluate(() => Math.max(...[...globalThis.document.querySelectorAll('.mon-ov .zo-l')].map(t => t.getBoundingClientRect().height)))).toBeLessThan(16);
});

test('beaucoup de vidéos ordinaires : 9 par colonne sur deux sorties, chacune démarre, colonne après colonne @critical', async ({ browserName: _ }, info) => {
  // Une vidéo 360p à fort débit (grain), copiée sous 27 noms : beaucoup de demandes au serveur local, peu de décodage.
  const media = path.join(root, 'Régie LED', 'media'), N = leger ? 4 : 9, names = Array.from({ length: N * 3 }, (_, i) => `v${i}`);
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=' + (leger ? '320x180' : '640x360') + ':rate=25', '-t', '10', '-vf', 'noise=alls=30:allf=t', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '8M', '-pix_fmt', 'yuv420p', path.join(media, 'v0.mp4')]);
  for (const n of names.slice(1)) fs.copyFileSync(path.join(media, 'v0.mp4'), path.join(media, n + '.mp4'));
  const W = 640, H = 360, zones = Array.from({ length: N }, (_, i) => ({ x: (i % 3) * W, y: Math.floor(i / 3) * H, w: W, h: H }));
  await load(zones, zones.map((_, i) => [[names[i], names[N + i]], i]));
  await regie.evaluate(async ([names, N]) => {
    const M = await import('/js/model.js'), j = await (await fetch('/api/show')).json(), s = j.show || j; s.cols = 3;
    s.layers.forEach((l, i) => { const c = M.newClip('video', { name: names[2 * N + i], src: `/media/${names[2 * N + i]}.mp4`, fit: 'stretch' }); s.clips[c.id] = c; s.cells[l.id].push(c.id); });
    s.outputs.push({ ...M.newOutput(s, 'salle'), id: 'salle' }); Object.assign(s.scenes[0], { layers: s.layers, cells: s.cells, cols: 3 });
    await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(M.normalizeShow(s)) });
  }, [names, N]);
  await regie.reload(); await expect(regie.locator('#grid .cell[data-clip]').first()).toBeVisible();
  const out = await openOut(), [salle] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.evaluate(() => { globalThis.open('output.html?out=salle'); })]);
  await salle.waitForFunction(() => globalThis.__eng?.show); await petite();
  const ready = (w, c) => w.evaluate(want => { const e = globalThis.__eng; return e.layers().filter((l, i) => { const rt = e.rt[l.id], s = rt?.cur && e.sources.get(rt.cur.sid); return s?.src.ready && s.src.clip.name === want[i] && s.src.v.currentTime > 0; }).length; }, names.slice(c * N, c * N + N));
  const times = [];
  for (const c of [0, 1, 2, 0, 2, 1]) {
    const t = Date.now(); await column(c);
    for (const w of [out, salle]) await expect.poll(() => ready(w, c), { timeout: leger ? 40_000 : 15_000, intervals: [50], message: `colonne ${c + 1}` }).toBe(N);
    times.push(Date.now() - t);
  }
  const ips = await out.evaluate(() => new Promise(ok => { let n = 0; const t0 = globalThis.performance.now(), f = t => { n++; if (t - t0 > 3000) ok(Math.round(n / 3)); else globalThis.requestAnimationFrame(f); }; globalThis.requestAnimationFrame(f); }));
  const txt = `démarrage des ${N * 2} vidéos : ${times.join(', ')} ms ; sortie ${ips} images/s`; info.annotations.push({ type: 'mesure', description: txt }); console.log(`MESURE ${process.platform} · ${txt}`);
  expect(errors).toEqual([]);
});

test('écran retour : diaporama, effet et chrono visibles ; la pause l’arrête ; reprendre un clip ne change pas ce qu’il montre @critical', async () => {
  await load([], [[['a', 'b'], null]]);
  const ids = await regie.evaluate(async () => {
    const M = await import('/js/model.js'), j = await (await fetch('/api/show')).json(), s = j.show || j, L = {};
    const add = (n, clip) => { const l = M.newLayer(n); clip.retour = true; s.clips[clip.id] = clip; s.layers.push(l); s.cells[l.id] = [clip.id, null]; L[n] = { l: l.id, c: clip.id }; };
    add('video', M.newClip('video', { name: 'R', src: '/media/a.mp4', fit: 'stretch' }));
    add('diapo', M.newClip('slideshow', { name: 'D', fit: 'stretch', items: [{ src: '/media/b.mp4', type: 'video', name: 'b' }] }));
    add('effet', M.newClip('gen', { name: 'E', fit: 'stretch' }));
    add('chrono', M.newClip('text', { name: 'C', mode: 'countdown' }));
    Object.assign(s.scenes[0], { layers: s.layers, cells: s.cells }); s.outputs.push({ ...M.newOutput(s, 'retour'), id: 'retour', mode: 'retour', timer: { x: 0.6, y: 0.6, w: 0.38, h: 0.38 } });
    await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(M.normalizeShow(s)) }); return L;
  });
  await regie.reload(); await expect(regie.locator('#grid .cell[data-clip]').first()).toBeVisible();
  const [w] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), regie.evaluate(() => { globalThis.open('output.html?out=retour'); })]);
  w.on('pageerror', e => errors.push('retour : ' + e.message)); await w.waitForFunction(() => globalThis.__eng?.show); await petite();
  // L'état est posé directement dans la fenêtre : seul ce qu'elle en fait est essayé ici.
  const set = layers => w.evaluate(layers => { const e = globalThis.__eng; e.setState(e.show, { ...e.live, layers }); }, layers);
  const on = (n, t0, x = {}) => ({ [ids[n].l]: { clipId: ids[n].c, t0, fade: 0, ...x } });
  /** Luminosité la plus forte à gauche (visuel) et dans le cadre du chrono, dont le blanc des chiffres. */
  const seen = () => w.evaluate(() => new Promise(ok => globalThis.requestAnimationFrame(() => { const c = globalThis.__eng.canvas, x = new globalThis.OffscreenCanvas(200, 100).getContext('2d'); x.drawImage(c, 0, 0, 200, 100); const top = (a, b, w, h, f) => { const d = x.getImageData(a, b, w, h).data; let m = 0; for (let i = 0; i < d.length; i += 4) m = Math.max(m, f(d[i], d[i + 1], d[i + 2])); return m; }; ok([top(0, 0, 100, 50, Math.max) > 60, top(120, 60, 76, 38, Math.min) > 150].join()); })));
  for (const n of ['video', 'diapo', 'effet']) { await set({ ...on(n, Date.now()), ...on('chrono', Date.now()) }); await expect.poll(seen, { timeout: 15_000, message: n }).toBe('true,true'); }
  // Pause : la vidéo du retour s'arrête, puis repart.
  const t0 = Date.now(); await set(on('video', t0)); const time = () => w.evaluate(() => [...globalThis.__eng.sources.values()].find(e => e.src.v && !e.src.idle)?.src.v.currentTime ?? -1);
  await expect.poll(time, { timeout: 15_000 }).toBeGreaterThan(0.3); await set(on('video', t0, { pausedAt: Date.now() })); await w.waitForTimeout(400);
  const a = await time(); await w.waitForTimeout(600); expect(await time()).toBe(a);
  // Vidéo lancée avant le diaporama, mise en pause puis reprise : le retour garde le diaporama, lancé en dernier.
  const now = Date.now(), pick = () => w.evaluate(() => globalThis.__eng.retourPick({ id: 'x' }).main);
  await set({}); await w.waitForTimeout(200);                 // tout arrêté : la vidéo repart comme un vrai lancement
  await set(on('video', now - 60_000)); await w.waitForTimeout(200); await set({ ...on('video', now - 60_000), ...on('diapo', now - 30_000) }); await expect.poll(pick).toBe(ids.diapo.c);
  await set({ ...on('video', now - 5_000, { at: now - 60_000 }), ...on('diapo', now - 30_000) }); await w.waitForTimeout(300); expect(await pick()).toBe(ids.diapo.c);
  await set({ ...on('video', Date.now()), ...on('diapo', now - 30_000) }); await expect.poll(pick).toBe(ids.video.c);      // relancée pour de bon : elle revient
  // La régie garde cet instant à la pause, à la reprise et sur « Recommencer ».
  await regie.evaluate(() => { globalThis.__st = []; new globalThis.BroadcastChannel('regie-led').onmessage = e => { if (e.data?.live) globalThis.__st.push(e.data.live.layers); }; });
  const sent = () => regie.evaluate(l => { const L = globalThis.__st.at(-1)?.[l]; return L ? [!!L.at && L.at < L.t0, !!L.pausedAt].join() : ''; }, ids.video.l);
  await regie.locator(`#grid .cell[data-clip="${ids.video.c}"]`).first().click();
  for (const want of ['false,true', 'true,false']) { await regie.locator('[data-act="pause-toggle"]').first().click(); await expect.poll(sent).toBe(want); await regie.waitForTimeout(300); }
  // Diaporama avec vidéo : à la reprise après une pause, sa vidéo repart là où elle s'était arrêtée.
  const d0 = Date.now(); await set({}); await w.waitForTimeout(200); await set(on('diapo', d0));
  const sub = () => w.evaluate(() => { const s = [...globalThis.__eng.sources.values()].flatMap(e => [...(e.src.subs?.values() || [])]).find(x => x.v); return s ? s.v.currentTime : -1; });
  await w.waitForTimeout(200); expect(await sub()).toBeLessThan(leger ? 1.5 : 0.9);                     // relancé juste après son arrêt : il repart du début
  await expect.poll(sub, { timeout: 15_000, intervals: [50] }).toBeGreaterThan(1.2); const p0 = Date.now(); await set(on('diapo', d0, { pausedAt: p0 })); await w.waitForTimeout(1000);
  const stop = await sub(); await set(on('diapo', d0 + Date.now() - p0)); await w.waitForTimeout(150); expect(await sub()).toBeGreaterThan(stop - 0.3);
  expect(errors).toEqual([]);
});

test('clip simple dessiné directement : même image que le dessin complet (cadrage, rognage, mélange, opacité, texte, effets) @critical', async () => {
  await load([{ x: 100, y: 80, w: 700, h: 500 }, { x: 900, y: 200, w: 600, h: 400, shape: 'cercle' }], [[['a', 'b']], [['b', 'a'], 0], [['a', 'b'], 1]]);
  await regie.evaluate(async () => {
    const M = await import('/js/model.js'), j = await (await fetch('/api/show')).json(), s = j.show || j, l = M.newLayer('T'), c = M.newClip('text', { name: 'T', mode: 'text', text: 'Essai', color: '#33ccff', bg: 'bar', bgColor: '#800040', bgAlpha: 0.5 });
    s.clips[c.id] = c; s.layers.push(l); s.cells[l.id] = [c.id, null]; Object.assign(s.scenes[0], { layers: s.layers, cells: s.cells });
    await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(M.normalizeShow(s)) });
  });
  await regie.reload(); await expect(regie.locator('#grid .cell[data-clip]').first()).toBeVisible();
  const out = await openOut(); await column(0);
  await expect.poll(() => out.evaluate(() => Object.values(globalThis.__eng.rt).length === 4 && Object.values(globalThis.__eng.rt).every(r => r.cur && r.started && !r.prev)), { timeout: 20_000 }).toBe(true);
  await out.waitForTimeout(600);
  const r = await out.evaluate(() => {
    const e = globalThis.__eng, gl = e.gl, L = e.layers(), res = {}, now = Date.now;
    globalThis.Date.now = () => 1e12 + 12345;                       // effets au tempo : même instant pour les deux dessins
    const shot = full => { e.full = full; e.frame(); const d = new Uint8Array(e.cw * e.ch * 4); gl.bindFramebuffer(gl.FRAMEBUFFER, e.compT.fbo); gl.readPixels(0, 0, e.cw, e.ch, gl.RGBA, gl.UNSIGNED_BYTE, d); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return d; };
    const clips = L.map(l => e.show.clips[e.rt[l.id].cur.clipId]), fx0 = L.map(l => ({ ...l.fx }));
    for (const rt of Object.values(e.rt)) { rt.fadeT0 = 0; rt.fade = 0; }
    const cases = { normal: {}, add: { blend: 'add' }, screen: { blend: 'screen' }, multiply: { blend: 'multiply' }, cadrage: { clip: { fit: 'contain', scale: 0.8, x: 0.3, y: -0.2, cropL: 0.1, cropT: 0.15 } }, rempli: { clip: { fit: 'cover', scale: 1.2 } }, tourne: { clip: { rot: 20 } }, effets: { fx: { hue: 0.3, pulse: 0.6, rgb: 0.4 } } };
    for (const [n, k] of Object.entries(cases)) {
      L.forEach((l, i) => { l.opacity = 0.7; l.blend = i && k.blend || 'normal'; l.fx = { ...fx0[i], ...k.fx }; Object.assign(clips[i], { fit: 'stretch', scale: 1, x: 0, y: 0, rot: 0, cropL: 0, cropT: 0 }, k.clip); });
      const a = shot(false), b = shot(true); let pire = 0, vus = 0; for (let i = 0; i < a.length; i++) { pire = Math.max(pire, Math.abs(a[i] - b[i])); if (i % 4 < 3 && a[i]) vus++; } res[n] = [pire <= 3 || pire, vus > 1e5];
    }
    globalThis.Date.now = now; return res;
  });
  for (const [n, v] of Object.entries(r)) expect(v, n).toEqual([true, true]);
  expect(Object.keys(r).length).toBe(8); expect(errors).toEqual([]);
});
