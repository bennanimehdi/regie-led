/* Moteur d'image et de son : défauts trouvés par relecture dans la nuit du 25/12 (docs/registre-bugs.md, B1 à B21, Me1 à Me7).
 * Un moteur « sortie » neuf tourne dans la page de la régie avec un show fabriqué. Chaque essai échouait avant la correction. */
import { test, expect, _electron as electron } from '@playwright/test';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const FFMPEG = createRequire(import.meta.url)('ffmpeg-static');
function executable() {
  if (process.env.REGIE_LED_EXE) return process.env.REGIE_LED_EXE;
  if (process.platform === 'win32') return path.resolve('dist/win-unpacked/Regie LED.exe');
  return path.resolve('dist', fs.readdirSync('dist').find(d => /^mac/.test(d)), 'Regie LED.app/Contents/MacOS/Regie LED');
}
let app, page, root;
test.beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-led-moteur-')); const media = path.join(root, 'Régie LED', 'media'); fs.mkdirSync(media, { recursive: true });
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', path.join(media, 'son.mp4')]);
  for (const c of ['red', 'blue', 'white']) execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=${c}:size=64x36`, '-frames:v', '1', path.join(media, c + '.png')]);
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=white@0.5:size=64x36,format=rgba', '-frames:v', '1', path.join(media, 'demi.png')]);
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=white@0.5:size=5000x200,format=rgba', '-frames:v', '1', path.join(media, 'demi-grande.png')]);
  app = await electron.launch({ executablePath: executable(), env: { ...process.env, REGIE_LED_PROFILE: path.join(root, 'profil'), REGIE_LED_DIR: path.join(root, 'Régie LED') }, timeout: 60_000 });
  page = await app.firstWindow(); await page.waitForFunction(() => globalThis.localStorage.getItem('regieLed.prep') !== null, null, { timeout: 30_000 });
});
test.afterAll(async () => {
  await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {}); await app?.close().catch(() => {});
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});
test.beforeEach(() => page.evaluate(async () => {
  const [M, { Engine }] = await Promise.all([import('/js/model.js'), import('/js/engine.js')]);
  globalThis.banc?.fin();
  const show = M.defaultShow(); for (const id of Object.keys(show.clips)) delete show.clips[id]; show.comp = { w: 320, h: 180 }; show.output = { w: 320, h: 180 };
  for (const l of show.layers) { l.fade = 0; l.zone = ''; }
  const eng = new Engine({ role: 'output' }), live = { layers: {}, bpm: 120, beat0: 0 }, notes = []; eng.note = m => notes.push(m); eng.canvas.width = 320; eng.canvas.height = 180;
  let on = true, each = null; eng.setState(show, live);
  const tour = () => { if (!on) return; eng.frame(); eng.present("comp", 320, 180); each?.(); globalThis.requestAnimationFrame(tour); }; globalThis.requestAnimationFrame(tour);
  globalThis.banc = { M, show, live, eng, notes, each: f => { each = f; }, fin: () => { on = false; eng.reset(); eng.gl.getExtension('WEBGL_lose_context')?.loseContext(); },
    clip: (type, o = {}) => { const c = M.newClip(type, { hold: false, ...o }); show.clips[c.id] = c; return c; },
    mettre: (i, c, o = {}) => { live.layers[show.layers[i].id] = c ? { clipId: c.id, t0: Date.now(), at: Date.now(), fade: 0, ...o } : { clipId: null, t0: Date.now() }; },
    src: i => eng.sources.get(eng.rt[show.layers[i].id]?.cur?.sid)?.src, attendre: ms => new Promise(r => setTimeout(r, ms)),
    quand: async (f, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = f(); if (v) return v; await new Promise(r => setTimeout(r, 20)); } throw new Error('jamais arrivé : ' + f); },
    // Lu juste après present(), dans la même image : le canvas n'est pas gardé ensuite.
    pixel: (x = 160, y = 90) => { eng.present('comp', 320, 180); const p = new Uint8Array(4); eng.gl.readPixels(x, y, 1, 1, eng.gl.RGBA, eng.gl.UNSIGNED_BYTE, p); return [...p].slice(0, 3); } };
}));
const run = f => page.evaluate(f);

test('B1 : même vidéo dans deux zones, une seule avec le son, elle s’entend sans coupure', async () => {
  const r = await run(async () => {
    const b = globalThis.banc, t0 = Date.now(), A = b.clip('video', { src: '/media/son.mp4', volume: 0.8 }), B = b.clip('video', { src: '/media/son.mp4', volume: 0 });
    b.mettre(0, A, { t0 }); b.mettre(1, B, { t0 }); await b.quand(() => b.src(0)?.ready); await b.attendre(200);
    const s = b.src(0), vus = new Set(); let bascules = 0; s.v.addEventListener('volumechange', () => bascules++); b.each(() => vus.add(s.v.muted ? 'coupé' : s.v.volume.toFixed(1)));
    await b.attendre(800); return { partagee: s === b.src(1), vus: [...vus], bascules };
  });
  expect(r).toEqual({ partagee: true, vus: ['0.8'], bascules: 0 });
});
test('B3 : effet calé sur le tempo sans « TAP », il bouge en douceur', async () => {
  const n = await run(async () => {
    const b = globalThis.banc; b.mettre(0, b.clip('gen', { kind: 'plasma', sync: true, speed: 1, density: 1 })); await b.quand(() => b.src(0)?.ready);
    const vus = new Set(); for (let i = 0; i < 12; i++) { await b.attendre(70); vus.add([40, 90, 140, 200, 260].map(x => b.pixel(x, 70).join()).join('|')); } return vus.size;
  });
  expect(n).toBeGreaterThan(6);
});
test('B4 et Me3 : diaporama avec vidéos, le son suit le calque et s’arrête avec lui ; les lecteurs de durée sont fermés', async () => {
  const r = await run(async () => {
    const b = globalThis.banc, D = b.clip('slideshow', { items: [{ type: 'video', src: '/media/son.mp4' }], volume: 0.6, fade: 0, end: 'loop' }); b.mettre(0, D); await b.quand(() => b.src(0)?.ready); await b.attendre(300);
    const s = b.src(0), v = [...s.subs.values()][0].v, son = () => (v.muted ? 0 : +v.volume.toFixed(1)), out = { joue: son(), sondes: s.probes.filter(p => p.src).length };
    b.show.layers[0].mute = true; await b.attendre(150); out.masque = son(); b.show.layers[0].mute = false; await b.attendre(150); out.retour = son();
    b.mettre(0, null); await b.attendre(300); out.retire = son(); out.arrete = v.paused; return out;
  });
  expect(r).toEqual({ joue: 0.6, sondes: 0, masque: 0, retour: 0.6, retire: 0, arrete: true });
});
test('B5 : vidéo coincée en plein déplacement, elle repart ; sans données d’avance, on lui laisse le temps', async () => {
  test.setTimeout(60_000);
  const r = await run(async () => {
    const b = globalThis.banc; b.mettre(0, b.clip('video', { src: '/media/son.mp4' })); await b.quand(() => b.src(0)?.ready); await b.attendre(500);
    const s = b.src(0), v = s.v, t = v.currentTime; for (const [k, x] of [['seeking', true], ['readyState', 1], ['currentTime', t]]) Object.defineProperty(v, k, { configurable: true, get: () => x, set() {} });
    const t1 = Date.now(); await b.quand(() => b.src(0) !== s && b.src(0)?.ready && !b.src(0).stale, 20000); return { ms: Date.now() - t1, jamaisNoir: b.pixel().some(x => x > 0) };
  });
  expect(r.ms).toBeGreaterThan(5000); expect(r.jamaisNoir).toBe(true);
});
test('B6 et B16 : diaporama « enchaîner » relancé, sa fin compte de nouveau ; en pause, la diapositive qui s’efface aussi', async () => {
  const r = await run(async () => {
    const b = globalThis.banc; let fins = 0; b.eng.onEnded = () => fins++; const D = b.clip('slideshow', { items: [{ type: 'image', src: '/media/red.png' }], dur: 0.5, fade: 0, end: 'next' });
    b.mettre(0, D); await b.quand(() => fins === 1, 4000); b.mettre(0, D); await b.quand(() => fins === 2, 3000).catch(() => {});
    const V = b.clip('slideshow', { items: [{ type: 'video', src: '/media/son.mp4' }, { type: 'image', src: '/media/red.png' }], dur: 2, fade: 3, end: 'hold' }); b.mettre(1, V, { t0: Date.now() - 5000 });
    const s = await b.quand(() => b.src(1)?.subs?.size === 2 && b.src(1)); await b.quand(() => [...s.subs.keys()].length === 2 && s.readyAt[1]); const v = s.subs.get(0).v; await b.quand(() => !v.paused);
    b.live.layers[b.show.layers[1].id].pausedAt = Date.now(); await b.attendre(300); return { fins, pause: v.paused };
  });
  expect(r).toEqual({ fins: 2, pause: true });
});
test('B7 et B9 : clip lent à venir ou fichier remplacé, l’image précédente reste, jamais de noir', async () => {
  const r = await run(async () => {
    const b = globalThis.banc, R = b.clip('image', { src: '/media/red.png', fit: 'stretch' }); b.mettre(0, R); await b.quand(() => b.pixel()[0] > 200);
    b.mettre(0, b.clip('screen')); await b.attendre(4600); const lent = b.pixel()[0] > 200; b.mettre(0, R); await b.quand(() => b.pixel()[0] > 200);
    let noir = 0; b.each(() => { const p = b.pixel(); if (p[0] < 50 && p[2] < 50) noir++; }); R.src = '/media/blue.png'; await b.quand(() => b.pixel()[2] > 200); return { lent, noir };
  });
  expect(r).toEqual({ lent: true, noir: 0 });
});
test('B10 : caméra débranchée, dernière image gardée, reprise dès qu’elle revient', async () => {
  const r = await run(async () => {
    const b = globalThis.banc, md = globalThis.navigator.mediaDevices, vrai = md.getUserMedia, cv = globalThis.document.createElement('canvas'), x = cv.getContext('2d'); cv.width = 64; cv.height = 36; let n = 0, flux;
    const peindre = setInterval(() => { x.fillStyle = 'rgb(255,' + (n++ % 9) + ',0)'; x.fillRect(0, 0, 64, 36); }, 30); let ouvertures = 0; md.getUserMedia = async () => { ouvertures++; return (flux = cv.captureStream(30)); };
    try {
      b.mettre(0, b.clip('camera', { fit: 'stretch' })); await b.quand(() => b.src(0)?.ready && b.pixel()[0] > 200); let noir = 0; b.each(() => { if (b.pixel()[0] < 100) noir++; });
      const t = flux.getVideoTracks()[0]; t.stop(); t.dispatchEvent(new Event('ended')); await b.quand(() => ouvertures >= 2, 5000).catch(() => {}); await b.attendre(500); return { ouvertures, noir, ok: b.src(0).ready && !b.src(0).error };
    } finally { clearInterval(peindre); md.getUserMedia = vrai; }
  });
  expect(r).toEqual({ ouvertures: 2, noir: 0, ok: true });
});
test('B11 : page suivante puis retour immédiat, la page demandée reste affichée', async () => {
  const r = await run(async () => {
    const jpg = async c => { const cv = new globalThis.OffscreenCanvas(64, 36), x = cv.getContext('2d'); x.fillStyle = c; x.fillRect(0, 0, 64, 36); return cv.convertToBlob({ type: 'image/jpeg', quality: 1 }); };
    for (const [i, c] of [[1, 'rgb(255,0,0)'], [2, 'rgb(0,0,255)']]) await fetch('/api/doc-page?tok=essai1&i=' + i, { method: 'POST', body: await jpg(c) }); const d = await (await fetch('/api/doc-done?tok=essai1&name=Essai.pdf', { method: 'POST' })).json();
    const b = globalThis.banc, C = b.clip('doc', { doc: d.id, pages: 2, page: 0, fit: 'stretch' }); b.mettre(0, C); await b.quand(() => b.pixel()[0] > 200);
    let bleu = 0; b.each(() => { if (b.pixel()[2] > 200) bleu++; }); C.page = 1; b.eng.frame(); C.page = 0; await b.attendre(700); const avant = bleu; C.page = 1; await b.quand(() => b.pixel()[2] > 200, 3000); return { avant, apres: bleu > 0 };
  });
  expect(r).toEqual({ avant: 0, apres: true });
});
test('B12 : image absente au lancement, elle apparaît dès que le fichier revient', async () => {
  await run(async () => { const b = globalThis.banc; b.mettre(0, b.clip('image', { src: '/media/tard.png', fit: 'stretch' })); await b.attendre(400); });
  fs.copyFileSync(path.join(root, 'Régie LED', 'media', 'red.png'), path.join(root, 'Régie LED', 'media', 'tard.png'));
  expect(await run(async () => { const b = globalThis.banc; await b.quand(() => b.pixel()[0] > 200, 6000); return !b.src(0).error; })).toBe(true);
});
test('B13 : transparence à 50 %, même gris en image, en grande image et en diaporama', async () => {
  const r = await run(async () => {
    const b = globalThis.banc, lire = async c => { b.mettre(0, c); await b.quand(() => b.src(0)?.clip.id === c.id && b.src(0).ready); await b.attendre(100); return b.pixel()[0]; };
    return [await lire(b.clip('image', { src: '/media/demi.png', fit: 'stretch' })), await lire(b.clip('image', { src: '/media/demi-grande.png', fit: 'stretch' })), await lire(b.clip('slideshow', { items: [{ type: 'image', src: '/media/demi.png' }], fit: 'stretch', fade: 0, dur: 9 }))];
  });
  for (const v of r) expect(Math.abs(v - 128), r.join()).toBeLessThan(6);
});
test('B14 : nouveau clip lancé au début d’un fondu, l’image du mur ne saute pas', async () => {
  const r = await run(async () => {
    const b = globalThis.banc, c = n => b.clip('image', { src: `/media/${n}.png`, fit: 'stretch' }), W = c('white'), N = c('blue'), R = c('red'); b.mettre(0, W); await b.quand(() => b.pixel()[1] > 200);
    b.mettre(0, N, { fade: 2 }); await b.quand(() => { const rt = b.eng.rt[b.show.layers[0].id]; return rt.cur.clipId === N.id && rt.started && rt.t > 0.1 && rt.t < 0.4; }); const avant = b.pixel()[1]; b.mettre(0, R, { fade: 2 }); await b.quand(() => b.eng.rt[b.show.layers[0].id].cur.clipId === R.id && b.eng.rt[b.show.layers[0].id].started); b.eng.frame(); return { avant, apres: b.pixel()[1] };
  });
  expect(r.apres, `vert ${r.avant} → ${r.apres}`).toBeGreaterThan(r.avant - 60);
});
test('B15 : même compte à rebours sur deux calques, chacun son départ', async () => {
  const r = await run(async () => {
    const b = globalThis.banc, C = b.clip('text', { mode: 'countdown', cdMode: 'duree', cdMin: 10 }), t = Date.now(); b.mettre(0, C, { t0: t - 60000 }); await b.attendre(100); b.mettre(1, C, { t0: t }); await b.attendre(200);
    return [0, 1].map(i => Math.round((t - b.src(i).t0) / 1000));
  });
  expect(r).toEqual([60, 0]);
});
test('B8 : vitesse changée en route, la vidéo ne saute pas, même recalculée', async () => {
  const r = await run(async () => {
    const b = globalThis.banc, V = b.clip('video', { src: '/media/son.mp4', speed: 1 }); b.mettre(0, V); await b.quand(() => b.src(0)?.ready); await b.attendre(1500);
    const s = b.src(0), L = b.live.layers[b.show.layers[0].id]; let sauts = 0; s.v.addEventListener('seeking', () => sauts++); const M = await import('/js/model.js');
    M.keepPlace?.(L, 1, 0.5, Date.now()); V.speed = 0.5; await b.attendre(400); const attendu = (Date.now() - L.t0) / 1000 * 0.5; return { sauts, ecart: Math.abs(s.v.currentTime - attendu) < 0.35 };
  });
  expect(r).toEqual({ sauts: 0, ecart: true });
});

test('R1 : diaporama repris après une pause, aucun éclair noir', async () => {
  const r = await run(async () => {
    const b = globalThis.banc, c = b.clip('slideshow', { dur: 30, fade: 1, end: 'loop', items: [{ type: 'image', src: '/media/red.png' }, { type: 'image', src: '/media/blue.png' }] }), id = b.show.layers[0].id;
    b.mettre(0, c); await b.quand(() => b.pixel()[0] > 230); const L = b.live.layers[id], p = L.pausedAt = Date.now(); await b.attendre(400);
    let bas = 255; b.each(() => { bas = Math.min(bas, b.pixel()[0]); }); delete L.pausedAt; L.t0 += Date.now() - p; await b.attendre(700); return bas;
  });
  expect(r).toBeGreaterThan(225);
});

test('R2 : même image ou caméra sur un autre calque, une seule source ; un compte à rebours garde la sienne', async () => {
  const r = await run(async () => {
    const b = globalThis.banc, c = b.clip('image', { src: '/media/red.png', fit: 'stretch' }); b.mettre(0, c); await b.quand(() => b.src(0)?.ready); await b.attendre(60); b.mettre(1, c, { t0: Date.now() + 5 }); await b.quand(() => b.src(1));
    const { M, eng } = b; return { une: b.src(0) === b.src(1), timed: ['camera', 'screen', 'doc'].map(t => eng.timed(M.newClip(t))), chrono: eng.timed(M.newClip('text', { mode: 'countdown' })) };
  });
  expect(r).toEqual({ une: true, timed: [false, false, false], chrono: true });
});

test('R3 : aperçu en sommeil, l’ancien clip quitte le moteur', async () => {
  const r = await run(async () => {
    const b = globalThis.banc; b.eng.role = 'preview'; b.eng.asleep = {}; const a = b.clip('image', { src: '/media/red.png', fit: 'stretch' }), v = b.clip('video', { src: '/media/son.mp4' }), rt = () => b.eng.rt[b.show.layers[0].id];
    b.mettre(0, a); await b.quand(() => b.src(0)?.ready); b.mettre(0, v); await b.attendre(600); return { dort: b.src(0).dormant, ancien: rt().prev };
  });
  expect(r).toEqual({ dort: true, ancien: null });
});

test('R4 : une zone quitte une vidéo partagée (vitesse, relance), jamais de noir', async () => {
  const r = await run(async () => {
    const b = globalThis.banc, t0 = Date.now(), A = b.clip('video', { src: '/media/son.mp4', fit: 'stretch', volume: 0 }), B = b.clip('video', { src: '/media/son.mp4', fit: 'stretch', volume: 0 }), [l1, l2] = b.show.layers, o = {};
    b.show.slices = []; b.mettre(0, A, { t0 }); b.mettre(1, B, { t0 }); await b.quand(() => b.src(0)?.ready && b.src(0) === b.src(1)); l1.mute = true;       // le calque 2 seul est visible, le 1 garde la lecture
    await b.attendre(200); const essai = async f => { let noir = 0, n = 0; b.each(() => { n++; if (b.pixel(20, 170).reduce((x, y) => x + y) < 30) noir++; }); f(); await b.attendre(1200); b.each(null); return { n: n > 20, noir }; };
    o.temoin = await essai(() => {}); o.vitesse = await essai(() => { B.speed = 1.5; }); o.separees = b.src(0) !== b.src(1);
    B.speed = 1; b.mettre(1, B, { t0: b.live.layers[l1.id].t0 }); await b.attendre(800); o.relance = await essai(() => { b.live.layers[l2.id].t0 = Date.now(); }); return o;
  });
  expect(r).toEqual({ temoin: { n: true, noir: 0 }, vitesse: { n: true, noir: 0 }, separees: true, relance: { n: true, noir: 0 } });
});

test('R8 : calque arrêté au début d’un fondu, l’ancien clip s’efface sans remonter', async () => {
  const r = await run(async () => {
    const b = globalThis.banc, a = b.clip('image', { src: '/media/white.png', fit: 'stretch' }), c = b.clip('image', { src: '/media/red.png', fit: 'stretch' }), id = b.show.layers[0].id;
    b.mettre(0, a); await b.quand(() => b.pixel()[2] > 240); b.mettre(0, c, { fade: 2 }); await b.quand(() => b.pixel()[2] < 180); const avant = b.pixel()[2];
    let haut = 0; b.each(() => { haut = Math.max(haut, b.pixel()[2]); }); b.live.layers[id] = { clipId: null, t0: Date.now(), fade: 2 }; await b.attendre(500); return haut - avant;
  });
  expect(r).toBeLessThan(12);
});

test('médias abîmés, vides, faux ou disparus : l’ancien clip reste au mur, le moteur continue, tout repart', async () => {
  test.setTimeout(120_000);
  const media = path.join(root, 'Régie LED', 'media'), bon = fs.readFileSync(path.join(media, 'son.mp4')), W = (n, b) => fs.writeFileSync(path.join(media, n), b);
  W('vide.mp4', ''); W('texte.mp4', 'pas une vidéo '.repeat(500)); W('coupe.mp4', bon.subarray(0, bon.length >> 1)); W('vide.png', ''); W('coupe.png', fs.readFileSync(path.join(media, 'red.png')).subarray(0, 60));
  const troue = Buffer.from(bon); for (let i = Math.round(bon.length * 0.3); i < bon.length * 0.6; i++) troue[i] = (i * 7919) & 255; W('troue.mp4', troue);
  const r = await run(async () => {
    const b = globalThis.banc, out = {}, fond = b.clip('image', { src: '/media/blue.png', fit: 'stretch' }), erreurs = []; globalThis.addEventListener('unhandledrejection', e => erreurs.push(String(e.reason)));
    for (const [type, src] of [['video', 'vide.mp4'], ['video', 'texte.mp4'], ['image', 'vide.png'], ['image', 'coupe.png'], ['video', 'absente.mp4'], ['image', 'absente.png']]) {
      b.mettre(0, fond); await b.quand(() => b.pixel()[2] > 230); let noir = 0; b.each(() => { if (b.pixel().reduce((x, y) => x + y) < 30) noir++; });
      b.mettre(0, b.clip(type, { src: '/media/' + src, fit: 'stretch' })); await b.attendre(1500); b.each(null); out[src] = { noir, erreur: !!b.src(0)?.error };
    }
    // Abîmée au milieu, ou coupée : lue comme elle peut, jamais un moteur arrêté.
    for (const src of ['troue.mp4', 'coupe.mp4']) { b.mettre(0, b.clip('video', { src: '/media/' + src, fit: 'stretch' })); await b.attendre(5000); }
    const n = b.eng.stamp; b.mettre(0, b.clip('video', { src: '/media/son.mp4', fit: 'stretch' })); await b.quand(() => b.src(0)?.ready); await b.attendre(500);
    return { out, vivant: b.eng.stamp > n && !b.eng.lost, bonne: b.pixel(20, 170).reduce((x, y) => x + y) > 30, erreurs };
  });
  const attendu = { noir: 0, erreur: true };
  expect(r).toEqual({ out: { 'vide.mp4': attendu, 'texte.mp4': attendu, 'vide.png': attendu, 'coupe.png': attendu, 'absente.mp4': attendu, 'absente.png': attendu }, vivant: true, bonne: true, erreurs: [] });
});

test('vidéo supprimée du disque pendant sa lecture : le moteur continue ; remise, elle repart', async () => {
  const media = path.join(root, 'Régie LED', 'media'), f = path.join(media, 'partie.mp4'); fs.copyFileSync(path.join(media, 'son.mp4'), f);
  await run(async () => { const b = globalThis.banc, c = globalThis.cl = b.clip('video', { src: '/media/partie.mp4', fit: 'stretch' }); b.mettre(0, c); await b.quand(() => b.src(0)?.ready); });
  fs.rmSync(f); await run(async () => { const b = globalThis.banc; b.mettre(0, globalThis.cl); await b.attendre(2500); }); fs.copyFileSync(path.join(media, 'son.mp4'), f);
  expect(await run(async () => { const b = globalThis.banc; await b.quand(() => b.src(0)?.ready && !b.src(0).error, 15000); return b.pixel(20, 170).reduce((x, y) => x + y) > 30 && !b.eng.lost; })).toBe(true);
});

test('mille changements de clips de tous types : rien ne s’accumule', async () => {
  test.setTimeout(180_000);
  const r = await run(async () => {
    const b = globalThis.banc, { eng } = b, P = eng.gl, t = P.createTexture.bind(P), d = P.deleteTexture.bind(P), f = P.createFramebuffer.bind(P), g = P.deleteFramebuffer.bind(P); let tex = 0, tam = 0;
    P.createTexture = () => { tex++; return t(); }; P.deleteTexture = x => { if (x) tex--; d(x); }; P.createFramebuffer = () => { tam++; return f(); }; P.deleteFramebuffer = x => { if (x) tam--; g(x); };
    const C = [0, 1, 2].flatMap(() => [b.clip('image', { src: '/media/red.png' }), b.clip('video', { src: '/media/son.mp4', volume: 0 }), b.clip('text', { mode: 'text', text: 'A' }), b.clip('text', { mode: 'countdown', cdMin: 1 }), b.clip('gen', { kind: 'plasma' }), b.clip('slideshow', { dur: 1, items: [{ type: 'image', src: '/media/red.png' }, { type: 'video', src: '/media/son.mp4' }] })]);
    const calme = async () => { for (let i = 0; i < b.show.layers.length; i++) b.mettre(i, null); await b.attendre(6000); return { tex, tam, sources: eng.sources.size }; };
    for (let i = 0; i < 60; i++) { b.mettre(i % b.show.layers.length, C[i % C.length], { fade: 0.2 }); await b.attendre(40); } const avant = await calme();
    for (let i = 0; i < 1000; i++) { b.mettre((i * 7) % b.show.layers.length, C[(i * 5) % C.length], { fade: (i % 3) * 0.2 }); await b.attendre(40); } const apres = await calme();
    return { avant, apres };
  });
  expect(r.apres.sources).toBe(0); expect(r.apres.tex).toBeLessThanOrEqual(r.avant.tex); expect(r.apres.tam).toBeLessThanOrEqual(r.avant.tam);
});
