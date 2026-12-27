/* Windows : décodage des vidéos par la carte graphique ou le processeur (electron/decodage.js). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GPU_AMD, GPU_INTEL, GPU_NVIDIA, autoHwDecode, forgetOldChoice } from '../electron/decodage.js';

test('choix automatique : carte graphique avec Intel ou NVIDIA, processeur avec une AMD ou une carte inconnue', () => {
  for (const v of [[GPU_INTEL], [GPU_INTEL, 0x1414], [GPU_INTEL, GPU_NVIDIA], [GPU_NVIDIA]]) assert.equal(autoHwDecode(v), true);      // 0x1414 : écran virtuel Microsoft
  for (const v of [[GPU_AMD], [GPU_AMD, GPU_NVIDIA], [0x1414], [], undefined]) assert.equal(autoHwDecode(v), false);
});
test('NVIDIA avec un mode d’affichage de compatibilité : le processeur, la carte y figeait les vidéos', () => {
  assert.equal(autoHwDecode([GPU_INTEL, GPU_NVIDIA], false), false); assert.equal(autoHwDecode([GPU_INTEL], false), true);
});
test('ancien choix contraire à l’automatique : oublié une seule fois', () => {
  for (const [hwDecode, v, fluide] of [[false, [GPU_INTEL, GPU_NVIDIA], true], [false, [GPU_INTEL], true], [true, [GPU_INTEL, GPU_NVIDIA], false]]) {
    const s = { hwDecode, outFs: 'fullscreen' };
    assert.equal(forgetOldChoice(s, v, fluide), hwDecode); assert.deepEqual(s, { outFs: 'fullscreen', gpuVendors: v, hwDecodeRevu: true });
    s.hwDecode = hwDecode;                                                    // refait dans le menu : gardé
    assert.equal(forgetOldChoice(s, v, fluide), null); assert.equal(s.hwDecode, hwDecode);
  }
});
test('carte AMD seule : le choix « carte graphique » fait à la main est gardé', () => {
  const s = { hwDecode: true }; assert.equal(forgetOldChoice(s, [GPU_AMD]), null); assert.equal(s.hwDecode, true);
});
test('choix déjà bon, absent, ou cartes illisibles : rien n’est effacé', () => {
  const bon = { hwDecode: true }; assert.equal(forgetOldChoice(bon, [GPU_NVIDIA]), null); assert.equal(bon.hwDecode, true);
  const auto = {}; assert.equal(forgetOldChoice(auto, [GPU_NVIDIA]), null); assert.deepEqual(auto, {});
  for (const v of [null, []]) { const s = { hwDecode: true }; assert.equal(forgetOldChoice(s, v), null); assert.deepEqual(s, { hwDecode: true }); }
});
