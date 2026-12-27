// Vidéos MP4 « en morceaux » (téléchargées) : servies avec le sommaire qui leur manque, sans changer une image ni le fichier.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { bytes, plan, planOf } from '../morceaux.js';
import { startServer } from '../serve.js';

const FF = createRequire(import.meta.url)('ffmpeg-static'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-led-morceaux-')), f = n => path.join(dir, n), ff = (...a) => execFileSync(FF, ['-v', 'error', '-y', ...a], { maxBuffer: 1e8 });
const make = (nom, flags) => { ff('-i', f('base.mp4'), '-c', 'copy', ...flags, f(nom)); return f(nom); };
before(() => { ff('-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-bf', '0', '-c:a', 'aac', '-movflags', '+faststart', f('base.mp4')); });
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const plein = async (file, m, a = 0, b = m.size - 1) => { const L = []; for await (const x of bytes(file, m, a, b)) L.push(Buffer.from(x)); return Buffer.concat(L); };
const images = (file, map) => String(ff('-i', file, '-map', map, '-c', 'copy', '-f', 'framecrc', '-'));

for (const [nom, flags] of [['positions absolues', ['-movflags', 'frag_keyframe+empty_moov']], ['positions relatives', ['-movflags', 'frag_keyframe+empty_moov+default_base_moof']]]) {
  test(`vidéo en morceaux (${nom}) : sommaire ajouté, mêmes images, même son, fichier intact`, async () => {
    const file = make('m.mp4', flags), fd = fs.openSync(file, 'r'), avant = fs.readFileSync(fd), st = fs.fstatSync(fd), m = await planOf(file, st); assert.ok(m, 'reconnue');
    assert.equal(m.add.length, 2 * (40 + 12 * 20), 'un sommaire par piste, un morceau par seconde'); assert.equal(m.fix.length > 0, nom === 'positions absolues');
    let t = 0; for (let i = 0; i < 20; i++) t += m.add.readUInt32BE(44 + 12 * i); assert.ok(Math.abs(t / m.add.readUInt32BE(16) - 20) < 0.04, 'durée exacte à une image près');
    const v = await plein(file, m); assert.equal(v.length, m.size); fs.writeFileSync(f('v.mp4'), v);
    for (const map of ['0:v', '0:a']) assert.equal(images(f('v.mp4'), map), images(file, map));
    // Le lecteur demande des bouts quelconques : chacun doit être exactement celui du tout, même coupé au milieu d'une position corrigée.
    for (const a of [0, 1, m.cut - 3, m.cut, m.cut + 5, m.cut + m.add.length - 1, m.cut + m.add.length, ...m.fix.slice(0, 6).flatMap(x => [x.at - 2, x.at + 3, x.at + 8])]) for (const n of [1, 7, 5000]) { const b = Math.min(m.size - 1, a + n - 1); assert.ok((await plein(file, m, a, b)).equals(v.subarray(a, b + 1)), `octets ${a} à ${b}`); }
    const apres = Buffer.alloc(avant.length); assert.equal(fs.readSync(fd, apres, 0, apres.length, 0), avant.length); assert.equal(fs.fstatSync(fd).size, avant.length); fs.closeSync(fd); assert.ok(apres.equals(avant), 'fichier intact');
  });
}

test('vidéo ordinaire, déjà avec sommaire, coupée ou abîmée : envoyée telle quelle', async () => {
  const essai = async file => { const fh = await fs.promises.open(file, 'r'); try { return await plan(fh, fs.statSync(file).size); } finally { await fh.close(); } };
  assert.equal(await essai(f('base.mp4')), null); assert.equal(await essai(make('s.mp4', ['-movflags', 'frag_keyframe+empty_moov+global_sidx'])), null);
  // Image qui commence bien après le début (vide dans la liste d'édition), ou morceaux qui ne commencent pas par une image complète : le sommaire tromperait le lecteur.
  ff('-itsoffset', '5', '-i', f('base.mp4'), '-i', f('base.mp4'), '-map', '0:v', '-map', '1:a', '-c', 'copy', '-movflags', 'frag_keyframe+empty_moov+delay_moov', f('vide.mp4')); assert.ok(fs.readFileSync(f('vide.mp4')).includes('elst')); assert.equal(await essai(f('vide.mp4')), null);
  const cle = make('cle.mp4', ['-frag_duration', '400000', '-movflags', 'empty_moov+default_base_moof']); assert.ok(fs.readFileSync(cle).toString('latin1').split('moof').length > 40); assert.equal(await essai(cle), null);
  const b = fs.readFileSync(make('c.mp4', ['-movflags', 'frag_keyframe+empty_moov']));
  for (const n of [0, 5, 700, b.length >> 1, b.length - 9]) { fs.writeFileSync(f('coupe.mp4'), b.subarray(0, n)); assert.equal(await essai(f('coupe.mp4')), null, `coupée à ${n}`); }
  let g = 7; const h = k => { g = (g * 1103515245 + 12345) % 2147483648; return Math.floor(g / 2147483648 * k); };
  for (let i = 0; i < 300; i++) { const c = Buffer.from(b); for (let j = 0; j < 4; j++) c[h(3000)] = h(256); fs.writeFileSync(f('abime.mp4'), c); const file = f('abime.mp4'), m = await planOf(file, { size: c.length, mtimeMs: i }); if (m) assert.equal((await plein(file, m)).length, m.size); }      // jamais d'erreur ni de blocage
});

test('serveur : taille, morceaux demandés et fin de fichier cohérents avec le sommaire ajouté ; fichier remplacé pris en compte', async () => {
  for (const d of ['data', 'media']) fs.mkdirSync(f(d), { recursive: true }); fs.copyFileSync(make('w.mp4', ['-movflags', 'frag_keyframe+empty_moov']), f('media/w.mp4'));
  const s = await startServer({ dataDir: f('data'), mediaDir: f('media'), port: 0 }), port = s.port || s.server?.address().port || s.address?.().port, u = `http://127.0.0.1:${port}/media/w.mp4`, get = r => fetch(u, r ? { headers: { Range: r } } : {});
  try {
    const tout = Buffer.from(await (await get()).arrayBuffer()), m = await planOf(f('media/w.mp4'), fs.statSync(f('media/w.mp4'))); assert.equal(tout.length, m.size); assert.ok(tout.equals(await plein(f('media/w.mp4'), m)));
    const x = await get('bytes=1000-'); assert.equal(x.status, 206); assert.equal(x.headers.get('content-range'), `bytes 1000-${m.size - 1}/${m.size}`); assert.ok(Buffer.from(await x.arrayBuffer()).equals(tout.subarray(1000)));
    const y = await get('bytes=-50'); assert.ok(Buffer.from(await y.arrayBuffer()).equals(tout.subarray(-50))); assert.equal((await get(`bytes=${m.size}-`)).status, 416);
    fs.copyFileSync(f('base.mp4'), f('media/w.mp4')); fs.utimesSync(f('media/w.mp4'), 1e9, 1e9); assert.ok(Buffer.from(await (await get()).arrayBuffer()).equals(fs.readFileSync(f('base.mp4'))));
    fs.writeFileSync(f('media/w.mp4'), ''); const z = await get(); assert.equal(z.status, 200); assert.equal((await z.arrayBuffer()).byteLength, 0);
  } finally { await (s.close?.() ?? s.server?.close()); }
});

test('lecture ratée au premier essai (fichier occupé) : la taille annoncée ne change plus ensuite', async () => {
  const file = make('occupe.mp4', ['-movflags', 'frag_keyframe+empty_moov']), st = fs.statSync(file), open = fs.promises.open; let n = 0;
  fs.promises.open = (...a) => (n++ ? open(...a) : Promise.reject(Object.assign(new Error('occupé'), { code: 'EBUSY' })));
  try { assert.equal(await planOf(file, st), null); assert.equal(await planOf(file, st), null); } finally { fs.promises.open = open; }
});
