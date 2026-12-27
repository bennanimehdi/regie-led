// Vidéos allégées (optimise.js) : règles de taille, lecture de la description ffmpeg, et vraie conversion avec le convertisseur
// livré dans l'application (ffmpeg-static), sur Mac, Windows et Linux (gate G2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { parseProbe, targetSize, copyFits, createOptimiser } from '../optimise.js';

const require = createRequire(import.meta.url);
let FFMPEG = null;
try { FFMPEG = require('ffmpeg-static'); if (!fs.existsSync(FFMPEG)) FFMPEG = null; } catch { FFMPEG = null; }

const PROBE_4K = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'a.mp4':
  Duration: 00:01:02.50, start: 0.000000, bitrate: 45000 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 3840x2160 [SAR 1:1 DAR 16:9], 44000 kb/s, 29.97 fps, 29.97 tbr, 30k tbn (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 192 kb/s (default)`;

test('description ffmpeg : taille, codec, images/s, durée, son', () => {
  assert.deepEqual(parseProbe(PROBE_4K), { codec: 'h264', w: 3840, h: 2160, fps: 29.97, dur: 62.5, audio: true });
  const hevc = PROBE_4K.replace('h264 (High)', 'hevc (Main)').replace(/\n.*Audio.*$/m, '');
  assert.equal(parseProbe(hevc).codec, 'hevc');
  assert.equal(parseProbe(hevc).audio, false);
  // vidéo de téléphone tournée : largeur et hauteur échangées
  assert.deepEqual(parseProbe(PROBE_4K + '\n      rotate          : 90').w, 2160);
  assert.equal(parseProbe('pas une vidéo'), null);
});

test('taille de la copie : couvre le mur, jamais sous le 1080p, jamais plus grande que l’original', () => {
  const v4k = { w: 3840, h: 2160, codec: 'h264' };
  assert.deepEqual(targetSize(v4k, { w: 1026, h: 769 }), { w: 1920, h: 1080 });            // le mur de Mehdi (4 écrans verticaux)
  assert.deepEqual(targetSize(v4k, { w: 2560, h: 1024 }), { w: 2560, h: 1440 });           // mur de 10 m : plus net que du 1080p
  assert.equal(targetSize(v4k, { w: 3840, h: 1080 }), null);                               // très grand mur : la 4K reste
  assert.equal(targetSize({ w: 1920, h: 1080, codec: 'h264' }, { w: 1026, h: 769 }), null); // déjà en 1080p H.264 : on n'y touche pas
  assert.deepEqual(targetSize({ w: 1920, h: 1080, codec: 'hevc' }, { w: 1026, h: 769 }), { w: 1920, h: 1080 });   // H.265 : recopiée en H.264
  assert.deepEqual(targetSize({ w: 2160, h: 3840, codec: 'h264' }, { w: 1026, h: 769 }), { w: 1080, h: 1920 });   // vidéo verticale
  assert.equal(targetSize({ w: 1280, h: 720, codec: 'h264' }, { w: 1920, h: 1080 }), null);  // plus petite que le 1080p : jamais agrandie
  const t = targetSize({ w: 4096, h: 2161, codec: 'h264' }, { w: 1000, h: 500 });
  assert.ok(t.w % 2 === 0 && t.h % 2 === 0, 'tailles paires (exigées par le H.264)');
});

test('une copie trop petite pour un mur agrandi n’est plus utilisée', () => {
  const e = { w: 1920, h: 1080, ow: 3840, oh: 2160 };
  assert.equal(copyFits(e, { w: 1026, h: 769 }), true);
  assert.equal(copyFits(e, { w: 1920, h: 1080 }), true);
  assert.equal(copyFits(e, { w: 3072, h: 1024 }), false);
  assert.equal(copyFits({}, { w: 100, h: 100 }), false);
});

/** Vidéo d'essai générée par le convertisseur lui-même (mire + bip). */
function makeVideo(file, w, h, sec = 1, codec = 'libx264') {
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=30`, '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', String(sec), '-c:v', codec, '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file]);
}
const until = async (fn, ms = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await new Promise(r => setTimeout(r, 100)); } throw new Error('délai dépassé'); };
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-opt-')), store = {}, logs = [];
  const o = createOptimiser({ ffmpeg: FFMPEG, mediaDir: dir, store, save: () => {}, log: (l, m) => logs.push(l + ' ' + m) });
  let n = 0; o.setHasher(async name => 'h' + (++n).toString().padStart(15, '0') + name.length);
  return { dir, store, logs, o };
}

test('conversion réelle : une 4K devient une copie 1080p H.264 lisible ; l’original est intact', { skip: !FFMPEG && 'convertisseur absent' }, async () => {
  const { dir, store, o } = setup();
  makeVideo(path.join(dir, 'boucle 4K.mp4'), 3840, 2160);
  const before = fs.readFileSync(path.join(dir, 'boucle 4K.mp4'));
  o.setComp({ w: 1026, h: 769 });
  o.add('boucle 4K.mp4');
  const st = await until(() => { const f = o.status().files['boucle 4K.mp4']; return f?.url && !f.job && f; });
  assert.equal(st.w, 1920); assert.equal(st.h, 1080);
  assert.match(st.url, /^\/media-opt\//);
  const copy = o.fileFor(decodeURIComponent(st.url.slice('/media-opt/'.length)));
  assert.ok(copy && fs.existsSync(copy), 'la copie existe');
  let txt = ''; try { execFileSync(FFMPEG, ['-hide_banner', '-i', copy], { stdio: 'pipe' }); } catch (e) { txt = String(e.stderr); }
  const info = parseProbe(txt);
  assert.equal(info.codec, 'h264'); assert.equal(info.w, 1920); assert.equal(info.h, 1080); assert.equal(info.audio, true);
  assert.ok(Buffer.compare(before, fs.readFileSync(path.join(dir, 'boucle 4K.mp4'))) === 0, 'original inchangé');
  assert.equal(store.opt['boucle 4K.mp4'].file, path.basename(copy));
  assert.equal(o.fileFor('../../etc/passwd'), null, 'seules les copies connues sont servies');
  // vidéo déjà légère : examinée, pas recopiée
  makeVideo(path.join(dir, 'petite.mp4'), 1280, 720);
  o.add('petite.mp4');
  await until(() => o.status().files['petite.mp4']?.skip);
  assert.equal(fs.readdirSync(path.join(dir, '.optimise')).length, 1);
  o.stop(); await fsp.rm(dir, { recursive: true, force: true });
});

test('pendant le show (pause) : la conversion en cours s’arrête, puis reprend et aboutit', { skip: !FFMPEG && 'convertisseur absent' }, async () => {
  const { dir, o } = setup();
  makeVideo(path.join(dir, 'longue.mp4'), 3840, 2160, 4);
  o.setComp({ w: 1026, h: 769 });
  o.add('longue.mp4');
  await until(() => o.status().files['longue.mp4']?.job === 'conversion');
  o.pause(true);
  await until(() => o.status().files['longue.mp4']?.job === 'attente');
  await new Promise(r => setTimeout(r, 600));
  assert.equal(o.status().files['longue.mp4'].job, 'attente', 'rien ne tourne pendant la pause');
  assert.equal(o.status().paused, true);
  assert.deepEqual(fs.readdirSync(path.join(dir, '.optimise')).filter(f => !f.startsWith('.en-cours-')), []);
  o.pause(false);
  const st = await until(() => { const f = o.status().files['longue.mp4']; return f?.url && !f.job && f; }, 120000);
  assert.equal(st.h, 1080);
  o.stop(); await fsp.rm(dir, { recursive: true, force: true });
});

test('rangement au démarrage pendant une conversion : la conversion en cours n’est pas effacée', { skip: !FFMPEG && 'convertisseur absent' }, async () => {
  const { dir, o } = setup();
  makeVideo(path.join(dir, 'longue 4K.mp4'), 3840, 2160, 3);
  o.setComp({ w: 1026, h: 769 });
  o.add('longue 4K.mp4');
  await until(() => fs.existsSync(path.join(dir, '.optimise')) && fs.readdirSync(path.join(dir, '.optimise')).some(f => f.startsWith('.en-cours-')));
  await o.tidy();                                                  // ce que fait le serveur 3 s après le lancement
  const st = await until(() => { const f = o.status().files['longue 4K.mp4']; return (f?.url || f?.error) && !(f.job && f.job !== 'erreur') && f; });
  assert.equal(st.error, undefined, 'conversion abîmée par le rangement : ' + st.error);
  assert.equal(st.w, 1920);
  o.stop(); await fsp.rm(dir, { recursive: true, force: true });
});

test('fichier abîmé : erreur notée, aucune copie, la régie garde l’original', { skip: !FFMPEG && 'convertisseur absent' }, async () => {
  const { dir, o, logs } = setup();
  fs.writeFileSync(path.join(dir, 'abime.mp4'), Buffer.alloc(5000, 7));
  o.add('abime.mp4');
  const st = await until(() => o.status().files['abime.mp4']?.job === 'erreur' && o.status().files['abime.mp4']);
  assert.ok(!st.url);
  assert.ok(logs.some(l => /impossible/.test(l)));
  o.stop(); await fsp.rm(dir, { recursive: true, force: true });
});

test('mur agrandi : la copie trop petite est refaite plus grande ; tidy() retire les copies orphelines', { skip: !FFMPEG && 'convertisseur absent' }, async () => {
  const { dir, store, o } = setup();
  makeVideo(path.join(dir, 'a.mp4'), 3840, 2160);
  o.setComp({ w: 1026, h: 769 }); o.add('a.mp4');
  await until(() => o.status().files['a.mp4']?.url && !o.status().files['a.mp4'].job);
  o.setComp({ w: 2560, h: 1024 });
  const st = await until(() => { const f = o.status().files['a.mp4']; return f?.url && !f.job && f.w === 2560 && f; });
  assert.equal(st.h, 1440);
  assert.equal(fs.readdirSync(path.join(dir, '.optimise')).length, 1, 'l’ancienne copie est supprimée');
  fs.rmSync(path.join(dir, 'a.mp4'));
  await o.tidy();
  assert.deepEqual(Object.keys(store.opt), []); assert.deepEqual(fs.readdirSync(path.join(dir, '.optimise')), []);
  o.stop(); await fsp.rm(dir, { recursive: true, force: true });
});

test('sans convertisseur : fonction désactivée, rien ne plante', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-led-opt-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const o = createOptimiser({ ffmpeg: null, mediaDir: dir, store: {}, save: () => {} });
  o.add('x.mp4'); o.pause(true); o.pause(false); o.setComp({ w: 10, h: 10 });
  assert.equal(o.status().available, false);
  assert.deepEqual(Object.keys(o.status().files), []);
});

test('nom de fichier piégé (« __proto__ ») : simple clé, aucun objet abîmé', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-led-opt-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = { opt: JSON.parse('{"__proto__": {"file": "x.mp4"}}') }, before = ({}).file;
  const o = createOptimiser({ ffmpeg: FFMPEG || process.execPath, mediaDir: dir, store, save: () => {} });
  o.add('__proto__'); o.rename('a.mp4', '__proto__'); o.forget('constructor');
  assert.equal(({}).file, before);
  assert.equal(Object.getPrototypeOf(store.opt), null);
  assert.equal(JSON.parse(JSON.stringify(o.status())).files.__proto__?.url, '/media-opt/x.mp4');
  store.opt = Object.assign(Object.create(null), { 'a.mp4': { file: 'a-1920x1080.mp4' } });
  o.rename('a.mp4', 'b.mp4');
  assert.deepEqual(Object.keys(store.opt), ['b.mp4']);
  assert.equal(store.opt['b.mp4'].file, 'a-1920x1080.mp4');
  o.forget('b.mp4');
  assert.deepEqual(Object.keys(store.opt), []);
  o.stop();
});

// Convertisseur simulé, lent et réglable : les essais ci-dessous portent sur l'enchaînement, pas sur l'image (registre A2, A3, S6, S7).
const FAUX = process.platform !== 'win32';
function faux(hashMs = 0) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-opt-')), store = {}, bin = path.join(dir, 'faux.sh'), trace = path.join(dir, 'trace');
  fs.writeFileSync(bin, `#!/bin/sh
for a; do last="$a"; done
case "$*" in
  *-progress*|*libx264*) echo x >> "${trace}"; w=$(echo "$last" | sed -E 's/.*-([0-9]+x[0-9]+)\\.mp4$/\\1/'); echo "$w" > "$last"; i=0; while [ $i -lt 12 ]; do echo "out_time_us=500000"; sleep 0.05; i=$((i+1)); done; exit 0;;
esac
s=3840x2160; case "$last" in *en-cours*) s=$(cat "$last");; esac
echo "  Duration: 00:00:10.00, start: 0" >&2; echo "  Stream #0:0: Video: h264 (High), yuv420p, $s, 30 fps" >&2; exit 1
`, { mode: 0o755 });
  const o = createOptimiser({ ffmpeg: bin, mediaDir: dir, store, save: () => {} }); o.setHasher(async () => { await new Promise(r => setTimeout(r, hashMs)); return 'abcdef0123456789abcdef'; });
  o.setComp({ w: 1026, h: 769 }); fs.writeFileSync(path.join(dir, 'a.mp4'), 'x');
  return { dir, store, o, lancees: () => (fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').split('\n').length - 1 : 0), job: n => o.status().files[n]?.job, fin: async () => { o.stop(); await fsp.rm(dir, { recursive: true, force: true }); } };
}
const pause = ms => new Promise(r => setTimeout(r, ms));

test('A2 : sortie ouverte pendant l’examen d’une vidéo, aucune conversion ne démarre', { skip: !FAUX && 'script shell' }, async () => {
  const f = faux(300); f.o.add('a.mp4'); await until(() => f.job('a.mp4') === 'examen'); f.o.pause(true);
  await pause(900); assert.equal(f.lancees(), 0); assert.equal(f.job('a.mp4'), 'attente');
  f.o.pause(false); await until(() => f.o.status().files['a.mp4']?.url && !f.job('a.mp4')); await f.fin();
  const g = faux(300); g.o.add('a.mp4'); await until(() => g.job('a.mp4') === 'examen'); g.o.stop(); await pause(700); assert.equal(g.lancees(), 0, 'rien après l’arrêt'); await g.fin();
});
test('A3 : vidéo supprimée pendant sa conversion, tout s’arrête sans erreur', { skip: !FAUX && 'script shell' }, async () => {
  const f = faux(); f.o.add('a.mp4'); await until(() => f.job('a.mp4') === 'conversion'); fs.rmSync(path.join(f.dir, 'a.mp4')); f.o.forget('a.mp4');
  await pause(900); assert.equal(f.o.status().files['a.mp4'], undefined); assert.deepEqual(fs.readdirSync(path.join(f.dir, '.optimise')), []);
  fs.writeFileSync(path.join(f.dir, 'b.mp4'), 'x'); f.o.add('b.mp4'); await until(() => f.o.status().files['b.mp4']?.url && !f.job('b.mp4')); await f.fin();      // la file continue
});
test('S6 : vidéo renommée pendant l’attente ou la conversion, la copie suit', { skip: !FAUX && 'script shell' }, async () => {
  const f = faux(); fs.writeFileSync(path.join(f.dir, 'b.mp4'), 'y'); f.o.add('a.mp4'); f.o.add('b.mp4'); await until(() => f.job('a.mp4') === 'conversion');
  for (const [a, b] of [['a.mp4', 'a2.mp4'], ['b.mp4', 'b2.mp4']]) { fs.renameSync(path.join(f.dir, a), path.join(f.dir, b)); f.o.rename(a, b); }
  await until(() => ['a2.mp4', 'b2.mp4'].every(n => f.o.status().files[n]?.url && !f.job(n)));
  assert.deepEqual(Object.keys(f.o.status().files).sort(), ['a2.mp4', 'b2.mp4']); await f.fin();
});
test('S7 : mur agrandi pendant une conversion, la copie est refaite à la bonne taille', { skip: !FAUX && 'script shell' }, async () => {
  const f = faux(); f.o.add('a.mp4'); await until(() => f.job('a.mp4') === 'conversion'); f.o.setComp({ w: 2560, h: 1024 });
  await until(() => { const x = f.o.status().files['a.mp4']; return x?.w === 2560 && !x.job; }); await f.fin();
});
