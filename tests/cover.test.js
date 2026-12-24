import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCovered, opaqueFile, paintedBox } from '../js/cover.js';

const comp = { w: 1026, h: 641 }, zone = x => ({ x: x / 1026, y: 0, w: 256 / 1026, h: 1 });
const four = [0, 256, 513, 770].map(x => paintedBox(zone(x), comp));

test('scène du HP : quatre zones côte à côte cachent une vidéo plein écran, malgré les fentes de 1 px', () => {
  assert.equal(isCovered(paintedBox(null, comp), four), true);
});
test('une zone manque, est rétrécie ou décalée : la vidéo de derrière se voit', () => {
  const full = paintedBox(null, comp);
  for (let i = 0; i < 4; i++) assert.equal(isCovered(full, four.filter((_, j) => j !== i)), false);
  assert.equal(isCovered(full, [...four.slice(1), paintedBox(zone(0), comp, [0.9, 1])]), false);
  assert.equal(isCovered(full, [...four.slice(1), paintedBox(zone(0), comp, [1, 1], [0, 0.2])]), false);
  assert.equal(isCovered(full, []), false);
});
test('bandes noires (contenu plus petit que la zone) et zones partielles', () => {
  assert.deepEqual(paintedBox(null, { w: 100, h: 100 }, [1, 0.5]), [0, 25, 100, 75]);
  assert.deepEqual(paintedBox(null, { w: 100, h: 100 }, [3, 3], [0.5, 0]), [0, 0, 100, 100]);
  assert.equal(paintedBox(null, { w: 100, h: 100 }, [1, 1], [2, 0]), null);
  assert.equal(isCovered([0, 0, 50, 50], [[0, 0, 100, 50]]), true);
});
test('seuls les fichiers sans transparence cachent ce qui est derrière', () => {
  assert.equal(opaqueFile({ type: 'video', src: '/media/a.mp4' }), true);
  assert.equal(opaqueFile({ type: 'image', src: '/media/a.JPEG' }), true);
  for (const src of ['/media/a.webm', '/media/a.mov', '']) assert.equal(opaqueFile({ type: 'video', src }), false);
  assert.equal(opaqueFile({ type: 'image', src: '/media/a.png' }), false);
  assert.equal(opaqueFile({ type: 'text' }), false);
});
