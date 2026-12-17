/* global process, console, setTimeout, fetch, localStorage, document, OffscreenCanvas */
/* Banc d'essai léger, pour un PC sans carte graphique (Windows de GitHub) ou pour comparer deux versions : 27 petites vidéos, 9 par
 * colonne, une puis deux puis quatre sorties. Mesure seulement, sans seuil.   REGIE_LED_EXE=… node scripts/banc-leger.mjs [nom] */
import { createRequire } from 'node:module'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
const need = createRequire(import.meta.url), { _electron } = need('@playwright/test'), repo = path.resolve(import.meta.dirname, '..'), label = process.argv[2] || 'version', SOFT = !!process.env.SANS_GPU;
const exe = process.env.REGIE_LED_EXE || path.join(repo, process.platform === 'win32' ? 'dist/win-unpacked/Regie LED.exe' : 'dist/mac-arm64/Regie LED.app/Contents/MacOS/Regie LED');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-led-leger-')), media = path.join(root, 'Régie LED', 'media'); fs.mkdirSync(media, { recursive: true });
execFileSync(need('ffmpeg-static'), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25', '-t', '10', '-vf', 'noise=alls=30:allf=t', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '8M', '-pix_fmt', 'yuv420p', path.join(media, 'v0.mp4')]);
for (let i = 1; i < 27; i++) fs.copyFileSync(path.join(media, 'v0.mp4'), path.join(media, `v${i}.mp4`));
const app = await _electron.launch({ executablePath: exe, args: SOFT ? ['--use-angle=swiftshader', '--disable-accelerated-video-decode'] : [], env: { ...process.env, REGIE_LED_PROFILE: path.join(root, 'profil'), REGIE_LED_DIR: path.join(root, 'Régie LED') }, timeout: 90000 });
const sleep = ms => new Promise(r => setTimeout(r, ms)), errs = [], say = (...a) => console.log(`[${label}]`, ...a);
try {
  const r = await app.firstWindow(); r.setDefaultTimeout(120000); r.on('pageerror', e => errs.push('régie ' + e.message)); await r.waitForSelector('#grid'); await sleep(1500);
  await r.evaluate(async () => {
    const M = await import('/js/model.js'), s = M.defaultShow(); s.comp = { w: 960, h: 540 }; s.output = { w: 960, h: 540 }; s.clips = {}; s.files = []; s.cells = {}; s.cols = 3;
    s.slices = Array.from({ length: 9 }, (_, i) => { const z = M.newSlice(s, 'Z' + i); z.src = { x: (i % 3) * 320, y: Math.floor(i / 3) * 180, w: 320, h: 180, rot: 0 }; return z; });
    s.layers = s.slices.map((z, i) => ({ ...M.newLayer('C' + i), fade: 0.3, zone: z.id }));
    s.layers.forEach((l, i) => { s.cells[l.id] = [0, 1, 2].map(c => { const k = M.newClip('video', { name: 'v' + (c * 9 + i), src: `/media/v${c * 9 + i}.mp4`, fit: 'stretch', retour: i === 0 }); s.clips[k.id] = k; return k.id; }); });
    Object.assign(s.scenes[0], { layers: s.layers, cells: s.cells, cols: 3 }); s.scenes.length = 1; s.sceneId = s.scenes[0].id;
    const o = (id, x) => ({ ...M.newOutput(s, id), id, ...x }); s.outputs.push(o('salle', {}), o('zone', { mode: 'zone', zoneId: s.slices[0].id }), o('retour', { mode: 'retour' }));
    await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(M.normalizeShow(s)) }); localStorage.clear(); localStorage.setItem('regieLed.prep', '0');
  });
  await r.reload(); await r.waitForSelector('#grid .cell[data-clip]'); await sleep(2000);
  const W = {}, count = `globalThis.__n = 0; globalThis.__m = 0; { let l = 0; const f = t => { if (l) globalThis.__m = Math.max(globalThis.__m, t - l); l = t; globalThis.__n++; requestAnimationFrame(f); }; requestAnimationFrame(f); }`;
  await r.evaluate(count);
  say('moteur graphique', await r.evaluate(() => { const g = new OffscreenCanvas(1, 1).getContext('webgl2'), x = g?.getExtension('WEBGL_debug_renderer_info'); return g ? g.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : g.RENDERER) : 'aucun'; }), '·', os.cpus().length, 'cœurs', os.cpus()[0]?.model);
  const open = async id => {
    const [w] = await Promise.all([app.waitForEvent('window', { timeout: 60000 }), r.evaluate(i => { globalThis.open('output.html' + (i === 'main' ? '' : '?out=' + i)); }, id)]);
    w.setDefaultTimeout(120000); w.on('pageerror', e => errs.push(id + ' ' + e.message)); await w.waitForFunction(() => globalThis.__eng?.show); W[id] = w;
    await app.evaluate(({ BrowserWindow }, n) => { for (const x of BrowserWindow.getAllWindows()) if (x.webContents.getURL().includes('output.html') && !x.__place) { x.__place = 1; x.setBounds({ x: 20 + (n % 2) * 500, y: 20 + (n >> 1) * 320, width: 480, height: 300 }); } }, Object.keys(W).length);
    await w.evaluate(count);
  };
  const ready = (id, c) => W[id].evaluate(c => { const e = globalThis.__eng; return e.layers().filter((l, i) => { const x = e.rt[l.id], s = x?.cur && e.sources.get(x.cur.sid || x.cur.clipId); return s?.src.ready && s.src.clip.name === 'v' + (c * 9 + i); }).length; }, c);
  const step = async (name, ids) => {
    for (const id of ids) await open(id);
    const all = Object.keys(W), full = all.filter(i => i === 'main' || i === 'salle'), T = [];
    for (const c of [0, 1, 2, 0]) { const t = Date.now(); await r.evaluate(c => document.querySelector(`#grid .g-col[data-col="${c}"]`).click(), c); let k; do { await sleep(50); k = await Promise.all(full.map(i => ready(i, c))); } while (k.some(n => n < 9) && Date.now() - t < 40000); T.push(k.some(n => n < 9) ? `>40000 (${k.join('+')} prêtes)` : Date.now() - t); await sleep(1500); }
    const pages = [['régie', r], ...all.map(i => [i, W[i]])], t0 = Date.now(); await Promise.all(pages.map(([, p]) => p.evaluate(() => { globalThis.__n = 0; globalThis.__m = 0; globalThis.__q = globalThis.__eng ? [...globalThis.__eng.sources.values()].filter(e => e.src.v).map(e => [e.src.v, e.src.v.getVideoPlaybackQuality().totalVideoFrames]) : []; }))); await sleep(6000);
    const R = await Promise.all(pages.map(async ([n, p]) => { const x = await p.evaluate(() => [globalThis.__n, Math.round(globalThis.__m), globalThis.__q.filter(([v]) => !v.paused).map(([v, a]) => v.getVideoPlaybackQuality().totalVideoFrames - a)]); const s = (Date.now() - t0) / 1000; return `${n} ${(x[0] / s).toFixed(1)} i/s (pire ${x[1]} ms${x[2].length ? `, ${x[2].length} vidéos à ${(x[2].reduce((a, b) => a + b, 0) / x[2].length / s).toFixed(0)} i/s` : ''})`; }));
    say(name, '· vidéos prêtes en', T.join(', '), 'ms\n     ', R.join(' · '));
  };
  await step('1 sortie', ['main']); await step('2 sorties', ['salle']); await step('4 sorties', ['zone', 'retour']);
  say('erreurs', errs.length, errs.slice(0, 4));
} catch (e) { say('INTERROMPU', e.message.slice(0, 500), errs.slice(0, 4)); process.exitCode = 1; }
finally { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {}); await app.close().catch(() => {}); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); }
