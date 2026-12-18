/* global process, console, window, fetch, localStorage, setTimeout, URL */
// Plusieurs sorties sur un vrai 2e écran (télé, LED) : principale, une zone, autre salle, retour. Chacune est envoyée sur la télé,
// basculée en plein écran, ramenée ; puis deux sorties en même temps sur la télé, et un changement de taille de l'écran.
// Compte les plein écran refaits (boucle du 18/12) et le temps de réponse de la régie.   node scripts/essai-tele-sorties.mjs
import { _electron as electron } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-led-sorties-'));
const exe = process.env.REGIE_LED_EXE || path.resolve('dist', fs.readdirSync('dist').find(d => /^mac/.test(d)) || 'win-unpacked', process.platform === 'win32' ? 'Regie LED.exe' : 'Regie LED.app/Contents/MacOS/Regie LED');
const app = await electron.launch({ executablePath: exe, env: { ...process.env, REGIE_LED_PROFILE: path.join(root, 'profil'), REGIE_LED_DIR: path.join(root, 'Régie LED') }, timeout: 60000 });
const sleep = ms => new Promise(r => setTimeout(r, ms)), errs = []; let bad = 0;
const check = (ok, msg) => { if (!ok) bad++; console.log(ok ? '  ✓' : '  ✘', msg); };
try {
  const r = await app.firstWindow(); r.on('pageerror', e => errs.push('régie : ' + e.message)); await r.waitForSelector('#grid'); await sleep(1500);
  await r.evaluate(async () => {
    const M = await import('/js/model.js'), show = M.normalizeShow(await (await fetch('/api/show')).json());
    if (!show.slices.length) { const z = M.newSlice(show, 'Z1'); z.src = { x: 0, y: 0, w: 960, h: 540, rot: 0 }; show.slices.push(z); }
    const o = (id, name, x) => ({ ...M.newOutput(show, name), id, ...x });
    show.outputs = [show.outputs[0], o('zone', 'Zone', { mode: 'zone', zoneId: show.slices[0].id }), o('salle', 'Autre salle', {}), o('retour', 'Retour', { mode: 'retour' })];
    await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(M.normalizeShow(show)) });
    localStorage.clear();
  });
  await r.reload(); await r.waitForSelector('#grid'); await sleep(1500);
  const scr = await app.evaluate(({ screen }) => screen.getAllDisplays().map(d => ({ id: d.id, label: d.label, b: d.bounds, internal: d.internal })));
  const tv = scr.find(d => !d.internal) || scr[0];
  console.log('écrans :', scr.map(d => `${d.label} ${d.b.width}×${d.b.height}`).join(' + '), '— télé :', tv.label);
  const ids = ['main', 'zone', 'salle', 'retour'];
  for (const id of ids) {
    await Promise.all([app.waitForEvent('window', { timeout: 15000 }), r.evaluate(id => { globalThis.open('output.html' + (id === 'main' ? '' : '?out=' + id)); }, id)]);
    await sleep(800);
  }
  // Espion : chaque plein écran demandé est compté, par sortie.
  await app.evaluate(({ BrowserWindow }) => {
    globalThis.__fs = {};
    for (const w of BrowserWindow.getAllWindows()) {
      const u = w.webContents.getURL(); if (!/output\.html/.test(u)) continue;
      const id = new URL(u).searchParams.get('out') || 'main'; w.__id = id; globalThis.__fs[id] = 0;
      for (const k of ['setSimpleFullScreen', 'setFullScreen']) { const f = w[k].bind(w); w[k] = on => { globalThis.__fs[id]++; f(on); }; }
    }
  });
  const state = () => app.evaluate(({ BrowserWindow, screen }) => Object.fromEntries(BrowserWindow.getAllWindows().filter(w => w.__id).map(w => {
    const b = w.getBounds(), d = screen.getDisplayMatching(b); return [w.__id, { fs: w.isSimpleFullScreen() || w.isFullScreen(), ecran: d.label, juste: b.x === d.bounds.x && b.y === d.bounds.y && b.width === d.bounds.width && b.height === d.bounds.height, b: `${b.width}×${b.height}` }];
  })));
  const ping = async () => { const t = Date.now(); await r.evaluate(() => 1); return Date.now() - t; };
  const fsCalls = () => app.evaluate(() => { const c = { ...globalThis.__fs }; for (const k in globalThis.__fs) globalThis.__fs[k] = 0; return c; });
  const toggle = id => app.evaluate(({ BrowserWindow }, id) => { const w = BrowserWindow.getAllWindows().find(x => x.__id === id); if (process.platform === 'darwin') w.setSimpleFullScreen(!w.isSimpleFullScreen()); else w.setFullScreen(!w.isFullScreen()); }, id);

  console.log('\n1. Chaque sortie, seule sur la télé');
  for (const id of ids) {
    for (const o of ids) await r.evaluate(([o, v]) => window.regieDesktop.setOutputDisplay(o, v), [o, 'window']);
    await sleep(800); await fsCalls();
    await r.evaluate(([o, v]) => window.regieDesktop.setOutputDisplay(o, v), [id, tv.id]); await sleep(1500);
    let s = (await state())[id];
    check(s.fs && s.ecran === tv.label && s.juste, `${id} : plein écran sur ${s.ecran} (${s.b})`);
    for (let i = 0; i < 4; i++) { await toggle(id); await sleep(900); }
    await sleep(1500);
    s = (await state())[id]; const c = await fsCalls(), p = await ping();
    check(s.fs && s.juste && c[id] <= 4 + 2 && p < 300, `${id} : 4 bascules → ${c[id]} plein écran demandés (≤ 6), régie répond en ${p} ms`);
  }

  console.log('\n2. Deux sorties en même temps sur la télé (principale + retour)');
  for (const o of ids) await r.evaluate(([o, v]) => window.regieDesktop.setOutputDisplay(o, v), [o, ['main', 'retour'].includes(o) ? tv.id : 'window']);
  await sleep(2000); await fsCalls();
  await toggle('main'); await sleep(900); await toggle('main'); await sleep(900); await toggle('retour'); await sleep(900); await toggle('retour'); await sleep(2000);
  let c = await fsCalls(), p = await ping(), s = await state();
  check(c.main <= 4 && c.retour <= 4 && p < 300, `bascules croisées : principale ${c.main}, retour ${c.retour} plein écran demandés (≤ 4 chacun), régie ${p} ms`);
  check(s.main.fs && s.retour.fs, `les deux restent en plein écran (principale ${s.main.ecran}, retour ${s.retour.ecran})`);

  console.log('\n3. La télé annonce un changement de taille (comme un changement de résolution)');
  await app.evaluate(({ screen }, id) => { const d = screen.getAllDisplays().find(x => x.id === id); for (let i = 0; i < 10; i++) screen.emit('display-metrics-changed', {}, d, ['bounds', 'workArea']); }, tv.id);
  await sleep(3000);
  c = await fsCalls(); p = await ping(); s = await state();
  check(c.main <= 2 && c.retour <= 2 && p < 300, `10 annonces d'affilée : principale ${c.main}, retour ${c.retour} plein écran refaits (≤ 2 chacun), régie ${p} ms`);
  check(s.main.fs && s.main.juste && s.retour.fs && s.retour.juste, 'les deux sorties couvrent toujours la télé');

  console.log('\n4. La télé débranchée puis rebranchée : la principale y revient en plein écran');
  for (const o of ids) await r.evaluate(([o, v]) => window.regieDesktop.setOutputDisplay(o, v), [o, o === 'main' ? 'auto' : 'window']);
  await sleep(2000);
  await app.evaluate(({ BrowserWindow, screen }, id) => {
    const w = BrowserWindow.getAllWindows().find(x => x.__id === 'main'); if (process.platform === 'darwin') w.setSimpleFullScreen(false); else w.setFullScreen(false);
    w.setBounds({ x: 60, y: 60, width: 960, height: 540 });                       // comme après un débranchement : sur l'écran de la régie
    screen.emit('display-added', {}, screen.getAllDisplays().find(d => d.id === id));
  }, tv.id);
  await sleep(3000); s = await state(); p = await ping();
  check(s.main.fs && s.main.ecran === tv.label && s.main.juste, `principale de retour sur ${s.main.ecran} (${s.main.b}), plein écran : ${s.main.fs}, régie ${p} ms`);

  console.log('\n5. Toutes en automatique');
  for (const o of ids) await r.evaluate(([o]) => window.regieDesktop.setOutputDisplay(o, 'auto'), [o]);
  await sleep(2500); s = await state(); p = await ping();
  console.log('  ', JSON.stringify(s)); check(p < 300, `régie ${p} ms`);
  const cpu = await app.evaluate(({ app }) => app.getAppMetrics().reduce((a, m) => a + m.cpu.percentCPUUsage, 0));
  check(cpu < 150, `processeur de toute l'app : ${Math.round(cpu)} % d'un cœur`);
} finally {
  check(!errs.length, 'aucune erreur JavaScript ' + (errs.length ? JSON.stringify(errs.slice(0, 3)) : ''));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {});
  await app.close().catch(() => {});
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  console.log(bad ? `\n${bad} problème(s)` : '\nTout est bon'); process.exitCode = bad ? 1 : 0;
}
