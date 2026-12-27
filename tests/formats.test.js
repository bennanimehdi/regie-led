import test from 'node:test'; import assert from 'node:assert/strict';
import { readableCodecs, canRead, unreadable, formatName } from '../js/formats.js';
import { newHealth, outHealth } from '../js/health.js';
test('PC sans décodeur H.265 : H.265 et ProRes signalés, H.264 et VP9 non', () => {
  const t = readableCodecs(x => !/hvc1/.test(x)), names = new Set(['a', 'b', 'c', 'd']);
  assert.deepEqual([canRead('h264', t), canRead('vp9', t), canRead('hevc', t), canRead('prores', t), canRead(undefined, t)], [true, true, false, false, true]);
  assert.deepEqual(unreadable([{ name: 'a', codec: 'hevc' }, { name: 'b', codec: 'h264' }, { name: 'c', codec: 'prores' }, { name: 'ailleurs', codec: 'hevc' }], t, names).map(h => h.name), ['a', 'c']);
  assert.deepEqual(unreadable([{ name: 'a', codec: 'hevc' }], null, names), [], 'pas encore testé : rien d\'annoncé');
  assert.equal(formatName('hevc'), 'H.265'); assert.equal(formatName('truc'), 'TRUC');
});
test('clip illisible à la sortie : rouge tout de suite, avec son nom, même pendant l’ouverture', () => {
  const r = outHealth(newHealth(), { fps: 60, hz: 60, h: { videos: 0, illisibles: ['intro.mov'] } });
  assert.equal(r.lvl, 'bad'); assert.match(r.why.join(), /intro\.mov/);
});
