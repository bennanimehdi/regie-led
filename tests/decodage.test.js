/* Windows : décodage des vidéos par la carte graphique ou le processeur (electron/decodage.js). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GPU_AMD, GPU_INTEL, GPU_NVIDIA, autoHwDecode, forgetOldChoice } from '../electron/decodage.js';

test('choix automatique : carte graphique avec une puce Intel seule, processeur sinon', () => {
  assert.equal(autoHwDecode([GPU_INTEL]), true); assert.equal(autoHwDecode([GPU_INTEL, 0x1414]), true);      // 0x1414 : écran virtuel Microsoft
  for (const v of [[GPU_INTEL, GPU_NVIDIA], [GPU_NVIDIA], [GPU_AMD], [0x1414], [], undefined]) assert.equal(autoHwDecode(v), false);
});
test('ancien choix contraire à l’automatique : oublié une seule fois (Lenovo en carte graphique, HP en processeur)', () => {
  for (const [hwDecode, v] of [[true, [GPU_INTEL, GPU_NVIDIA]], [false, [GPU_INTEL]]]) {
    const s = { hwDecode, outFs: 'fullscreen' };
    assert.equal(forgetOldChoice(s, v), hwDecode); assert.deepEqual(s, { outFs: 'fullscreen', gpuVendors: v, hwDecodeRevu: true });
    s.hwDecode = hwDecode;                                                    // refait dans le menu : gardé
    assert.equal(forgetOldChoice(s, v), null); assert.equal(s.hwDecode, hwDecode);
  }
});
test('carte AMD seule : le choix « carte graphique » fait à la main est gardé', () => {
  const s = { hwDecode: true }; assert.equal(forgetOldChoice(s, [GPU_AMD]), null); assert.equal(s.hwDecode, true);
});
test('choix déjà bon, absent, ou cartes illisibles : rien n’est effacé', () => {
  const bon = { hwDecode: false }; assert.equal(forgetOldChoice(bon, [GPU_NVIDIA]), null); assert.equal(bon.hwDecode, false);
  const auto = {}; assert.equal(forgetOldChoice(auto, [GPU_NVIDIA]), null); assert.deepEqual(auto, {});
  for (const v of [null, []]) { const s = { hwDecode: true }; assert.equal(forgetOldChoice(s, v), null); assert.deepEqual(s, { hwDecode: true }); }
});
