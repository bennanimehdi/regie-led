/* global process, console, setTimeout, fetch, localStorage, document, requestAnimationFrame, OffscreenCanvas, performance */
/* Banc d'essai à plusieurs sorties (voir docs/banc-essai.md) : principale, une zone seule, autre salle (calques masqués) et écran
 * retour, ouvertes ensemble. Pour chacune : la bonne image, la fluidité, le son ; puis fermetures, rechargement et gel.
 * Application empaquetée, dossiers temporaires.   node scripts/banc-sorties.mjs   (TELE=1 : la principale reste en plein écran sur l'écran externe) */
import { createRequire } from 'node:module'; import fs from 'node:fs'; import path from 'node:path'; import { S, V, videos } from './banc-videos.mjs';
const repo = path.resolve(import.meta.dirname, '..'), { _electron } = createRequire(import.meta.url)('@playwright/test'), list = videos();
const root = fs.mkdtempSync(path.join(S, 'sorties-')), media = path.join(root, 'Régie LED', 'media'); fs.mkdirSync(media, { recursive: true });
for (const v of list) fs.linkSync(path.join(V, v.file), path.join(media, v.file));
const app = await _electron.launch({ executablePath: process.env.REGIE_LED_EXE || path.join(repo, process.platform === 'win32' ? 'dist/win-unpacked/Regie LED.exe' : 'dist/mac-arm64/Regie LED.app/Contents/MacOS/Regie LED'), env: { ...process.env, REGIE_LED_PROFILE: path.join(root, 'profil'), REGIE_LED_DIR: path.join(root, 'Régie LED') } });
const sleep = ms => new Promise(r => setTimeout(r, ms)), errs = []; let bad = 0;
const check = (ok, msg, plus = '') => { if (!ok) bad++; console.log(ok ? '  ✓' : '  ✘', msg, ok ? '' : plus); };
try {
  const r = await app.firstWindow(); r.on('pageerror', e => errs.push('régie : ' + e.message)); await r.waitForSelector('#grid'); await sleep(1500);
  await r.evaluate(async list => {
    const M = await import('/js/model.js'), show = M.defaultShow();
    show.comp = { w: 3840, h: 2160 }; show.output = { w: 3840, h: 2160 }; show.clips = {}; show.slices = []; show.files = list.map(v => v.file); show.cols = 3;
    [['rect', 100, 100, 1000, 560], ['cercle', 1300, 100, 800, 800], ['hexagone', 2300, 100, 900, 700], ['rect', 100, 1200, 1600, 900], ['losange', 2200, 1100, 900, 900]].forEach(([shape, x, y, w, h], i) => { const z = M.newSlice(show, 'Z' + (i + 1)); z.shape = shape; z.src = { x, y, w, h, rot: 0 }; show.slices.push(z); });
    show.layers = show.slices.map((z, i) => ({ ...M.newLayer('C' + (i + 1)), zone: z.id })); show.cells = {};
    show.layers.forEach((l, li) => { show.cells[l.id] = [0, 1, 2].map(c => { const v = list[(li * 5 + c * 7) % 30], k = M.newClip('video', { name: v.file.replace('.mp4', ''), src: '/media/' + v.file, volume: 0.2, retour: li === 4 }); show.clips[k.id] = k; return k.id; }); });
    Object.assign(show.scenes[0], { layers: show.layers, cells: show.cells, cols: 3 }); show.scenes.length = 1; show.sceneId = show.scenes[0].id;
    const o = (id, name, x) => ({ ...M.newOutput(show, name), id, ...x });
    show.outputs.push(o('zone', 'Zone 4', { mode: 'zone', zoneId: show.slices[3].id }), o('salle', 'Autre salle', { hidden: [show.layers[0].id, show.layers[1].id] }), o('retour', 'Retour', { mode: 'retour' }));
    await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(M.normalizeShow(show)) });
    localStorage.clear(); localStorage.setItem('regieLed.prep', '0');
  }, list);
  await r.reload(); await r.waitForSelector('#grid .cell[data-clip]'); await sleep(1500);
  const W = {}, ids = ['main', 'zone', 'salle', 'retour'];
  const open = async id => {
    const [w] = await Promise.all([app.waitForEvent('window', { timeout: 15000 }), r.evaluate(id => { globalThis.open('output.html' + (id === 'main' ? '' : '?out=' + id)); }, id)]);
    W[id] = w; w.on('pageerror', e => errs.push(id + ' : ' + e.message)); await w.waitForFunction(() => globalThis.__eng?.show);
    if (!(process.env.TELE && id === 'main')) await app.evaluate(({ BrowserWindow }, [i, q]) => { const w = BrowserWindow.getAllWindows().find(x => { const u = x.webContents.getURL(); return u.includes('output.html') && (q === 'main' ? !u.includes('out=') : u.includes('out=' + q)); }); w.setBounds({ x: 20 + (i % 2) * 620, y: 60 + (i >> 1) * 380, width: 600, height: 360 }); }, [ids.indexOf(id), id]);
    await w.evaluate(() => { globalThis.__g = []; let l = 0; const f = t => { if (l) globalThis.__g.push(t - l); l = t; requestAnimationFrame(f); }; requestAnimationFrame(f); });
  };
  /** Couleur à l'écran d'une sortie, aux fractions (x, y) de son image utile (bandes noires exclues). */
  const px = (id, pts, ar) => W[id].evaluate(([pts, ar]) => new Promise(ok => requestAnimationFrame(() => { const c = globalThis.__eng.canvas, x = new OffscreenCanvas(1, 1).getContext('2d'), w = Math.min(c.width, c.height * ar), h = Math.min(c.height, c.width / ar); ok(pts.map(([u, v]) => { x.drawImage(c, (c.width - w) / 2 + u * w, (c.height - h) / 2 + v * h, 1, 1, 0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data.slice(0, 3)]; })); })), [pts, ar]);
  const near = (a, b) => Math.max(...a.map((x, i) => Math.abs(x - b[i]))) < 45, BLACK = [0, 0, 0], color = (li, c) => list[(li * 5 + c * 7) % 30].color;
  const centers = [[600 / 3840, 380 / 2160], [1700 / 3840, 500 / 2160], [2750 / 3840, 450 / 2160], [900 / 3840, 1650 / 2160], [2650 / 3840, 1550 / 2160]], half = [[0.5, 0.5]], AR = 16 / 9;
  const want = (id, c) => id === 'zone' ? [color(3, c)] : id === 'retour' ? [color(4, c)] : centers.map((_, i) => (id === 'salle' && i < 2 ? BLACK : color(i, c)));
  const right = async (id, c, ms = 8000) => { const t = Date.now(); let got; do { got = await px(id, id === 'main' || id === 'salle' ? centers : half, AR); if (got.every((g, i) => near(g, want(id, c)[i]))) return [true, Date.now() - t]; await sleep(100); } while (Date.now() - t < ms); return [false, JSON.stringify({ vu: got, voulu: want(id, c) })]; };
  const all = async (c, label, which = Object.keys(W)) => { const R = await Promise.all(which.map(id => right(id, c))); for (const [i, id] of which.entries()) if (!R[i][0]) console.log('    état', id, await W[id].evaluate(() => { const e = globalThis.__eng; return JSON.stringify({ perdu: e.lost, refaits: e.rebuilt || 0, porte: [e.gate.rounds?.length, e.gate.pending(Date.now())], sources: [...e.sources].map(([k, s]) => [k.slice(-6), s.src.v?.readyState, s.src.v?.error?.code || 0, s.src.v?.videoWidth, +(s.src.v?.currentTime || 0).toFixed(1), ['ready', 'failed', 'waiting', 'idle', 'stilled', 'stale'].filter(p => s.src[p]).join('+')]) }); }).catch(x => x.message.slice(0, 200)));
    // Ce que montre VRAIMENT la fenêtre : relire le canvas peut rendre du noir alors que l'écran est juste (25/12).
    for (const [i, id] of which.entries()) if (!R[i][0]) console.log('    à l\'écran', id, await app.evaluate(async ({ BrowserWindow }, [q, pts, ar]) => { const w = BrowserWindow.getAllWindows().find(x => { const u = x.webContents.getURL(); return u.includes('output.html') && (q === 'main' ? !u.includes('out=') : u.includes('out=' + q)); }), m = (await w.webContents.capturePage()), { width: W, height: H } = m.getSize(), b = m.toBitmap(), k = Math.min(W, H * ar), h = Math.min(H, W / ar); return JSON.stringify(pts.map(([u, v]) => { const o = (Math.floor((H - h) / 2 + v * h) * W + Math.floor((W - k) / 2 + u * k)) * 4; return [b[o + 2], b[o + 1], b[o]]; })); }, [id, id === 'main' || id === 'salle' ? centers : half, AR]).catch(x => x.message.slice(0, 200)));
    which.forEach((id, i) => check(R[i][0], `${label} · ${id}${R[i][0] ? ` (${R[i][1]} ms)` : ''}`, R[i][1])); };
  const col = c => r.locator(`#grid .g-col[data-col="${c}"]`).click();
  const perf = async label => {
    console.log(label); await Promise.all(Object.values(W).map(w => w.evaluate(() => { globalThis.__g.length = 0; globalThis.__q = new Map([...globalThis.__eng.sources].filter(([, e]) => e.src.v).map(([id, e]) => [id, [e.src.v.getVideoPlaybackQuality().totalVideoFrames, e.src.v.getVideoPlaybackQuality().droppedVideoFrames]])); })));
    await sleep(6000);
    for (const [id, w] of Object.entries(W)) console.log('   ', id.padEnd(7), await w.evaluate(() => { const g = globalThis.__g, q = [...globalThis.__eng.sources].filter(([, e]) => e.src.v && !e.src.idle); return `${Math.round(g.length / 6)} images/s, pire ${Math.round(Math.max(...g))} ms, ${q.length} vidéos lues : ` + q.map(([id, e]) => { const a = globalThis.__q.get(id), b = e.src.v.getVideoPlaybackQuality(); return a ? Math.round((b.totalVideoFrames - a[0] - b.droppedVideoFrames + a[1]) / 6) + '/s' : '?'; }).join(' ') + ` · son ${q.some(([, e]) => !e.src.v.muted) ? 'oui' : 'non'}`; }));
    console.log('    mémoire', await app.evaluate(({ app }) => Math.round(app.getAppMetrics().reduce((a, m) => a + m.memory.workingSetSize, 0) / 1024)), 'Mo ·', await r.evaluate(() => document.querySelector('#health').title.replace(/\n/g, ' | ').slice(0, 260)));
  };
  await open('main'); await col(0); await all(0, 'principale seule'); await sleep(2000); await perf('Fluidité, 1 sortie');
  for (const id of ids.slice(1)) await open(id);
  await all(0, '4 sorties, colonne 1'); await sleep(2000); await perf('Fluidité, 4 sorties');
  for (const c of [1, 2, 0, 1]) { await col(c); await all(c, 'colonne ' + (c + 1)); }
  const muted = await Promise.all(ids.map(id => W[id].evaluate(() => [...globalThis.__eng.sources.values()].filter(e => e.src.v && !e.src.v.muted).length)));
  check(muted[0] > 0 && muted.slice(1).every(n => !n), 'son seulement sur la principale', muted.join());
  await r.locator('#blackout').click(); await sleep(1500);
  for (const id of ids) { const p = await px(id, half, AR); check(near(p[0], BLACK), 'noir · ' + id, p.join()); }
  await r.locator('#blackout').click(); await all(1, 'retour du noir');
  await W.salle.close(); delete W.salle; await col(2); await all(2, '« Autre salle » fermée'); await open('salle'); await all(2, '« Autre salle » rouverte');
  await W.main.close(); delete W.main; await col(0); await all(0, 'principale fermée'); await open('main'); await all(0, 'principale rouverte');
  await r.reload(); await r.waitForSelector('#grid .cell[data-clip]'); await sleep(1500); await all(0, 'régie rechargée'); await col(1); await all(1, 'régie rechargée, colonne 2');
  console.log('Gel de 6 s de la sortie « Zone 4 »'); const t = Date.now(); W.zone.evaluate(() => { const e = performance.now() + 6000; while (performance.now() < e) { /* gel volontaire */ } }).catch(() => {});
  await sleep(4500); const h = await r.evaluate(() => [document.querySelector('#health').className, document.querySelector('#health').title]); check(/bad/.test(h[0]) && /Zone 4/.test(h[1]) && /ne répond plus/.test(h[1]), 'gel signalé par la Santé', h.join());
  const g = await W.main.evaluate(() => Math.max(...globalThis.__g.slice(-300))); check(g < 60, `la principale reste fluide pendant le gel (pire ${Math.round(g)} ms)`);
  await sleep(Math.max(0, 7000 - Date.now() + t)); await col(2); await all(2, 'après le gel');
  console.log('BILAN', bad, 'défaut(s), erreurs', errs.length, [...new Set(errs)].slice(0, 5));
} catch (e) { console.log('INTERROMPU', e.message.slice(0, 700), errs.slice(0, 5)); process.exitCode = 1; }
finally { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {}); await app.close().catch(() => {}); fs.rmSync(root, { recursive: true, force: true }); }
if (bad) process.exitCode = 1;
