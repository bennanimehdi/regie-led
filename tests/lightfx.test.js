/* Tests des « Effets lumière » (js/lightfx.js) : node --test tests/lightfx.test.js */
import assert from 'node:assert/strict';
import * as L from '../js/lightfx.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);
const comp = { w: 1000, h: 300 };
// 4 écrans de gauche à droite + leurs centres x : 100, 350, 650, 900
const zones = [100, 350, 650, 900].map((x, i) => ({ id: 'z' + i, src: { x: x - 50, y: 0, w: 100, h: 100 } }));
const clip = (fx, extra = {}) => ({ id: 'c1', ...L.lfxSettings(fx, extra) });
const at = (c, beat, t = 0) => L.lightState(c, zones, comp, { beat, t });

// Ordre des écrans : gauche → droite, droite → gauche, centre → bords (les symétriques partagent un rang).
assert.deepEqual(L.zoneRanks(zones, 'lr', comp).rank, [0, 1, 2, 3]);
assert.deepEqual(L.zoneRanks(zones, 'rl', comp).rank, [3, 2, 1, 0]);
const ctr = L.zoneRanks(zones, 'centre', comp);
assert.deepEqual(ctr.rank, [1, 0, 0, 1]); assert.equal(ctr.steps, 2);
assert.deepEqual(L.zoneRanks([], 'lr', comp), { rank: [], steps: 1 });

// Strobo 1/4 de temps, flash 20 % : allumé au début de chaque quart de temps, éteint ensuite.
{
  const c = clip('strobe');
  assert.ok(at(c, 0.01).every(s => s.I === 1));
  assert.ok(at(c, 0.1).every(s => s.I === 0));
  assert.ok(at(c, 0.26).every(s => s.I === 1));
}
// Strobo hors tempo : 2 cycles par seconde.
{
  const c = clip('strobe', { lfxSync: false, lfxHz: 2 });
  assert.equal(at(c, 0, 0.01)[0].I, 1); assert.equal(at(c, 0, 0.3)[0].I, 0); assert.equal(at(c, 0, 0.51)[0].I, 1);
}
// Dimmer déphasé 360° sur 4 écrans : phases régulièrement décalées d'un quart de cycle.
{
  const st = at(clip('phase'), 0.8);       // cycle de 2 temps → position 0,4
  [0.4, 0.15, 0.9, 0.65].forEach((ph, i) => near(st[i].ph, ph));
  st.forEach(s => near(s.I, L.waveShape('sine', s.ph)));
}
// Dimmer en onde sans décalage : tous les écrans pareils ; intensité min respectée.
{
  const st = at(clip('wave', { lfxMin: 0.3 }), 0);
  st.forEach(s => near(s.I, 0.3));
}
// Chenillard sans traîne : exactement un écran allumé, qui avance dans l'ordre.
{
  const c = clip('chase', { lfxTrail: 0, lfxBeats: 4 });
  for (const [beat, lit] of [[0.1, 0], [1.1, 1], [2.1, 2], [3.1, 3], [4.1, 0]]) {
    const st = at(c, beat); assert.equal(st.filter(s => s.I === 1).length, 1, `beat ${beat}`); assert.equal(st[lit].I, 1, `beat ${beat}`);
  }
}
// Strobo chenillard : un seul écran par pas, pendant le flash.
{
  const c = clip('strobeChase');
  assert.deepEqual(at(c, 0.05).map(s => s.I), [1, 0, 0, 0]);
  assert.deepEqual(at(c, 0.3).map(s => s.I), [0, 1, 0, 0]);
  assert.ok(at(c, 0.2).every(s => s.I === 0));
}
// Remplissage : tout éteint au départ, tout allumé à mi-cycle, puis vidage.
{
  const c = clip('fill');
  assert.ok(at(c, 0.01).every(s => s.I === 0));
  assert.ok(at(c, 3.99).every(s => s.I === 1));
  assert.ok(at(c, 7.99).every(s => s.I === 0));
}
// Noir sec : intensité 0 partout ; Dimmer : le niveau.
assert.ok(at(clip('blackout'), 1.3).every(s => s.I === 0));
assert.ok(at(clip('dimmer', { lfxLevel: 0.4 }), 2).every(s => Math.abs(s.I - 0.4) < 1e-9));
// Blinder : plein au début du cycle, décroît ensuite.
{ const c = clip('blinder'); assert.equal(at(c, 0)[0].I, 1); assert.ok(at(c, 1)[0].I < 0.5); }
// Hasard déterministe : même résultat à chaque appel (régie et sortie identiques).
{
  const c = clip('random');
  assert.deepEqual(at(c, 5.5).map(s => s.I), at(c, 5.5).map(s => s.I));
  const c2 = clip('strobeRandom', { lfxDensity: 1 });
  assert.ok(at(c2, 0.01).every(s => s.I === 1));
}
// Couleurs au tempo : une couleur de la palette par temps, la suivante au temps suivant.
{
  const c = clip('colorStep', { lfxFade: 0, colorA: '#ff0000', colorB: '#00ff00', colorC: '#0000ff', colorD: '#ffffff' });
  assert.deepEqual(at(c, 0.5)[0].rgb, [1, 0, 0]);
  assert.deepEqual(at(c, 1.5)[0].rgb, [0, 1, 0]);
  assert.deepEqual(at(c, 4.5)[0].rgb, [1, 0, 0]);
}
// Le pack ne contient que des effets connus ; chaque effet a des réglages de départ.
for (const [name, fx] of L.LFX_PACK) assert.ok(L.LFX_IDS.includes(fx), name);
for (const id of L.LFX_IDS) assert.ok(L.LFX_EFFECT_DEFAULTS[id], id);
// Effet inconnu (show abîmé) : on retombe sur le strobo au lieu de planter.
assert.equal(L.lightState({ id: 'x', lfx: '???' }, zones, comp, { beat: 0 }).length, 4);
