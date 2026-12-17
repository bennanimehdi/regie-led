/* global process, console, setTimeout, fetch, localStorage, document, requestAnimationFrame, __g, __eng, __cols, __ev, __check */
/* Banc d'essai d'endurance (à lancer à la main, voir docs/banc-essai.md) : 30 vidéos 4K lourdes, 10 zones de toutes les formes,
 * 4 scènes, passages au hasard. Après chaque action : la bonne image est-elle dans chaque zone ? Application empaquetée, dossiers
 * temporaires : les vraies données ne sont jamais touchées.   node scripts/banc.mjs [durée s] [graine] [préparation 1/0] [vérifier 1/0] */
import { createRequire } from 'node:module'; import fs from 'node:fs'; import path from 'node:path'; import { S, V, videos } from './banc-videos.mjs';
const [dur = '120', seed = '1', PREP = '1', VERIF = '1'] = process.argv.slice(2), repo = path.resolve(import.meta.dirname, '..'), need = createRequire(import.meta.url);
const { _electron } = need('@playwright/test');
const list = videos();
let rs = +seed * 7919 + 1; const rnd = n => { rs = (rs * 1103515245 + 12345) % 2147483648; return Math.floor(rs / 2147483648 * n); };
const root = fs.mkdtempSync(path.join(S, 'essai-')), media = path.join(root, 'Régie LED', 'media'); fs.mkdirSync(media, { recursive: true });
for (const v of list) fs.linkSync(path.join(V, v.file), path.join(media, v.file));
const exe = process.env.REGIE_LED_EXE || path.join(repo, process.platform === 'win32' ? 'dist/win-unpacked/Regie LED.exe' : 'dist/mac-arm64/Regie LED.app/Contents/MacOS/Regie LED');
const app = await _electron.launch({ executablePath: exe, env: { ...process.env, REGIE_LED_PROFILE: path.join(root, 'profil'), REGIE_LED_DIR: path.join(root, 'Régie LED') }, timeout: 60000 });
const sleep = ms => new Promise(r => setTimeout(r, ms)), errs = []; let nBad = 0, nOk = 0;
const note = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(6), ...a); let T0 = Date.now();
try {
  const r = await app.firstWindow(); r.on('pageerror', e => errs.push('régie: ' + e.message)); r.on('console', m => m.type() === 'error' && errs.push('régie console: ' + m.text().slice(0, 200)));
  await r.waitForSelector('#grid');
  await r.evaluate(async ([list, prep]) => {
    const M = await import('/js/model.js'), show = M.defaultShow();
    show.name = 'BANC'; show.comp = { w: 3840, h: 2160 }; show.output = { w: 3840, h: 2160 }; show.clips = {}; show.slices = []; show.quick = [null, null, null]; show.files = list.map(v => v.file);
    const Z = [['rect', 100, 100, 1000, 560], ['carre', 1300, 80, 600, 600], ['losange', 2100, 60, 700, 700], ['cercle', 2950, 80, 800, 600], ['triangle', 100, 800, 700, 600], ['triangle2', 950, 800, 700, 600], ['hexagone', 1800, 800, 700, 600], ['libre', 2700, 800, 1000, 600], ['rect', 100, 1500, 1400, 560, 12], ['rect', 1800, 1500, 900, 560]];
    Z.forEach(([shape, x, y, w, h, rot = 0], i) => { const z = M.newSlice(show, 'Z' + (i + 1) + ' ' + shape); z.shape = shape; z.src = { x, y, w, h, rot };
      if (shape === 'libre') z.poly = [[0.1, 0], [0.9, 0.1], [1, 0.8], [0.6, 1], [0.1, 0.9]];
      if (i === 9) z.quad = [[1800, 1500], [2800, 1560], [2700, 2100], [1750, 2000]];
      show.slices.push(z); });
    const vids = list.map(v => { const c = M.newClip('video', { name: v.file.replace('.mp4', ''), src: '/media/' + encodeURIComponent(v.file), volume: 0.2 }); return c; });
    let n = 0; show.scenes = [0, 1, 2, 3].map(s => {
      const layers = [M.newLayer('Fond'), ...show.slices.map((z, i) => ({ ...M.newLayer('C' + (i + 1)), zone: z.id }))], cells = {};
      layers.forEach((l, li) => { cells[l.id] = Array.from({ length: 6 }, (_, c) => { if (li === 0 && c > 2) return null; const v = vids[(n++ * 7 + s * 3) % 30], k = { ...v, id: M.uid() }; show.clips[k.id] = k; return k.id; }); });
      return { id: M.uid(), name: 'S' + (s + 1), layers, cells, cols: 6 };
    });
    show.sceneId = show.scenes[0].id; show.layers = show.scenes[0].layers; show.cells = show.scenes[0].cells; show.cols = 6;
    await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(M.normalizeShow(show)) });
    localStorage.clear(); localStorage.setItem('regieLed.prep', prep);
  }, [list, PREP]);
  await r.reload(); await r.waitForSelector('#scenebar .sc'); await sleep(1500);
  const [out] = await Promise.all([app.waitForEvent('window'), r.locator('#open-out').click()]);
  out.on('pageerror', e => errs.push('sortie: ' + e.message)); out.on('console', m => /error|warning/.test(m.type()) && errs.push('sortie console: ' + m.text().slice(0, 200)));
  await out.waitForFunction(() => globalThis.__eng?.show);
  await out.evaluate(list => {
    globalThis.__g = []; let l = 0; const f = t => { if (l) __g.push(t - l); l = t; requestAnimationFrame(f); }; requestAnimationFrame(f);
    globalThis.__cols = Object.fromEntries(list.map(v => [v.file.replace('.mp4', ''), v.color]));
    const D = globalThis.__ev = []; const old = __eng.note; __eng.note = t => { D.push(t); old?.(t); };
    // attendu / vu au centre de chaque zone
    globalThis.__check = async () => {
      const M = globalThis.__M ||= await import('/js/model.js'), e = __eng, g = e.gl, bad = [], px = new Uint8Array(4), val = l => { const L = e.live.layers[l.id]; return L?.clipId && !l.mute ? e.show.clips[L.clipId] : null; };
      const ls = e.layers(), bg = val(ls[0]);
      g.bindFramebuffer(g.FRAMEBUFFER, e.compT.fbo);
      for (const z of e.show.slices) {
        const l = ls.find(x => x.zone === z.id), c = val(l); if (!c && bg) continue;      // zone vide : on voit un bout du fond, sans couleur connue
        const want = c ? __cols[c.name] : [0, 0, 0], p = M.zonePoint(z, 0.5, 0.62);
        g.readPixels(Math.round(p[0]), Math.round(e.ch - p[1]), 1, 1, g.RGBA, g.UNSIGNED_BYTE, px);
        const d = Math.max(...[0, 1, 2].map(i => Math.abs(px[i] - want[i])));
        if (d > 45) { const s = e.sources.get(e.rt[l.id]?.cur?.sid)?.src; bad.push({ z: z.name, c: c?.name, want: want.join(), vu: [...px.slice(0, 3)].join(), ready: s?.ready, rs: s?.v?.readyState, t: s?.v?.currentTime?.toFixed(2), err: s?.v?.error?.message }); }
      }
      g.bindFramebuffer(g.FRAMEBUFFER, null); return bad;
    };
  }, list);
  const stat = async () => out.evaluate(() => { const g = __g.splice(0), s = [...g].sort((a, b) => a - b), q = [...__eng.sources.values()].filter(e => e.src.v).map(e => e.src.v); return { ips: g.length ? Math.round(1000 / (g.reduce((a, b) => a + b, 0) / g.length)) : 0, pire: Math.round(s.at(-1) || 0), gros: g.filter(x => x > 50).length, sources: q.length, joue: q.filter(v => !v.paused && v.readyState > 2).length, ev: __ev.splice(0).map(t => t.replace(/« .*? »/, '').slice(0, 60)) }; });
  const mem = () => app.evaluate(({ app }) => Math.round(app.getAppMetrics().reduce((a, m) => a + m.memory.workingSetSize, 0) / 1024));
  const proc = () => app.evaluate(({ app }) => app.getAppMetrics().length);
  const health = () => r.evaluate(() => ({ t: document.querySelector('#health')?.title.replace(/\n/g, ' | ').slice(0, 420), c: document.querySelector('#health')?.className }));
  T0 = Date.now(); const lat = [], evs = {}; let step = 0, prev = '';
  while (Date.now() - T0 < +dur * 1000) {
    step++; const k = rnd(12); let what;
    try {
      if (k < 3) { const i = rnd(4); what = 'scène S' + (i + 1) + ' + colonne'; await r.locator('#scenebar .sc').nth(i).click({ timeout: 8000 }); await r.locator(`#grid .g-col[data-col="${rnd(6)}"]`).click({ timeout: 8000 }); if (PREP === '1') await r.keyboard.press('Enter'); }
      else if (k < 6) { what = 'colonne'; await r.locator(`#grid .g-col[data-col="${rnd(6)}"]`).click({ timeout: 8000 }); if (PREP === '1') await r.keyboard.press('Enter'); }
      else if (k < 10) { const n = 1 + rnd(4); what = n + ' clips'; for (let j = 0; j < n; j++) { const c = r.locator('#grid .cell[data-clip]'); await c.nth(rnd(await c.count())).click({ timeout: 8000, position: { x: 20, y: 20 } }); } if (PREP === '1') await r.keyboard.press('Enter'); }
      else if (k === 10) { what = 'rafale de 5 colonnes'; for (let j = 0; j < 5; j++) { await r.locator(`#grid .g-col[data-col="${rnd(6)}"]`).click({ timeout: 8000 }); if (PREP === '1') await r.keyboard.press('Enter'); await sleep(120); } }
      else { what = 'noir aller-retour'; await r.locator('#blackout').click(); await sleep(500); await r.locator('#blackout').click(); }
    } catch (e) { note('ACTION IMPOSSIBLE', what, e.message.split('\n').slice(0, 14).join(' | ').slice(0, 1500)); continue; }
    const t1 = Date.now(); let bad = null, ms = null;
    if (VERIF === '1') { do { await sleep(150); bad = await out.evaluate(() => __check()); } while (bad.length && Date.now() - t1 < 6000); ms = Date.now() - t1; lat.push(ms); if (bad.length) { nBad++; note('MAUVAISE IMAGE après 6 s :', what, JSON.stringify(bad)); } else nOk++; }
    await sleep(VERIF === '1' ? 300 : 2500);
    const s = await stat(); for (const e of s.ev) { const n = e.trim().split(/ à | retour|\(/)[0]; evs[n] = (evs[n] || 0) + 1; }
    const h = await health(); delete s.ev; const ht = h.t === prev ? '=' : h.t; prev = h.t;
    note(what.padEnd(22), ms == null ? '' : ms + ' ms', JSON.stringify(s), ht);
    if (step % 10 === 0) note('   mémoire Mo', await mem(), 'processus', await proc());
  }
  lat.sort((a, b) => a - b);
  console.log('BILAN étapes', step, 'bonnes', nOk, 'mauvaises', nBad, 'délai médian/90%/max', lat[lat.length >> 1], lat[Math.floor(lat.length * 0.9)], lat.at(-1), 'mémoire', await mem(), '\nvidéo:', JSON.stringify(evs), '\nerreurs', errs.length, [...new Set(errs)].slice(0, 12));
} catch (e) { console.log('BANC INTERROMPU', e.message.slice(0, 600), errs.slice(0, 5)); }
finally { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {}); await app.close().catch(() => {}); fs.rmSync(root, { recursive: true, force: true }); }
