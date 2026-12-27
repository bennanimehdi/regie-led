/* Même vidéo au même endroit sur toutes les sorties (js/calage.js). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Calage, lagOf, meetIn, pastEnd, shift, waitMore } from '../js/calage.js';

/** Vidéo d'une sortie : boucle de `len` s, en retard de `lag`, qui perd `derive` s par seconde. Rend l'écart restant, le temps pour rejoindre et les facteurs de vitesse vus. */
const jouer = ({ lag, ref = 0.2, len = 4, s = 30, derive = 0, rate = 1 }) => {
  const c = new Calage(), vus = new Set(); let k = 1, pris = null; for (let t = 0; t < s * 1000; t += 500) { lag += (derive - (k - 1) * rate) * 0.5; const d = shift(lag, ref, len); if (pris === null && Math.abs(d) <= 0.25) pris = t; k = c.step(t, d, false, rate); vus.add(k); }
  return { reste: Math.abs(shift(lag, ref, len)), pris, vus: [...vus], k };
};
test('retard : le même quel que soit l’instant de la mesure, vitesse et point de début compris', () => {
  assert.ok(Math.abs(lagOf({ t0: 1000, at: 4, a: 1, rate: 2 }, 3000) - 1) < 1e-9); assert.ok(Math.abs(lagOf({ t0: 1000, at: 6, a: 1, rate: 2 }, 4000) - 1) < 1e-9);
});
test('écart dans une boucle : le plus court des deux sens', () => {
  assert.ok(Math.abs(shift(3.9, 0, 4) + 0.1) < 1e-9); assert.ok(Math.abs(shift(1.9, 0, 4) - 1.9) < 1e-9); assert.equal(shift(NaN, 0, 4), 0); assert.equal(shift(3, 1, Infinity), 2);
});
test('sortie en retard ou en avance (HP, jusqu’à 1,9 s) : rejointe en moins de 8 s sans saut, puis vitesse normale', () => {
  for (const lag of [2.1, -0.6, 0.9, -1.7]) { const r = jouer({ lag }); assert.ok(r.reste <= 0.1 && r.pris <= 8000 && r.k === 1, JSON.stringify({ lag, ...r })); assert.ok(r.vus.every(k => k >= 0.7 && k <= 1.3)); }
});
test('écart invisible : vitesse normale ; vidéo qui cale sans cesse : elle suit au lieu de décrocher', () => {
  assert.deepEqual(jouer({ lag: 0.4 }).vus, [1]); assert.ok(jouer({ lag: 0.2, derive: 0.15, s: 600 }).reste < 0.5);
});
test('la principale ne donne plus de nouvelles : retour à la vitesse normale', () => {
  const c = new Calage(); c.step(0, 1, false); assert.ok(c.step(500, 1, false) > 1); assert.ok(c.idle(2000) > 1); assert.equal(c.idle(4000), 1);
  assert.equal(c.step(5000, 1, true), 1, 'en plein déplacement : rien');
});

test('écart de plusieurs secondes : un seul saut, puis en douceur ; pas un deuxième avant une minute', () => {
  const c = new Calage(); c.step(0, 8, false); assert.equal(c.step(500, 8, false), 1); assert.equal(c.jump, 8); c.jump = 0;
  c.step(1000, 5, false); assert.ok(c.step(1500, 5, false) > 1); assert.equal(c.jump, 0); c.factor = 1; c.seen = 1; c.step(61000, 5, false); assert.equal(c.jump, 5);
});

test('rendez-vous à l’ouverture : 0,3 s d’avance sur un ordinateur rapide, plus si les vidéos y sont lentes à charger, 2 s au plus', () => {
  assert.equal(meetIn(0, false), 300); assert.equal(meetIn(0, true), 1200); assert.equal(meetIn(1000, true), 1250); assert.equal(meetIn(100, false), 300); assert.equal(meetIn(100, true), 700); assert.equal(meetIn(9000, true), 2000);
});
test('ouverture en cours de route : 700 ms au moins sur un PC Windows (HP : partie trop tôt, elle calait) ; ailleurs, inchangé', () => {
  assert.equal(meetIn(41, true), 700); assert.equal(meetIn(0, true), 1200); assert.equal(meetIn(1200, true), 1500); assert.equal(meetIn(41, false), 300); assert.equal(meetIn(0, false), 300);
});
test('rendez-vous juste avant la fin d’une boucle : reporté au début de la suivante', () => {
  assert.ok(Math.abs(pastEnd(3.998, 4) - 0.002) < 1e-9); assert.ok(Math.abs(pastEnd(7.7, 4) - 0.3) < 1e-9); assert.equal(pastEnd(2, 4), 0); assert.equal(pastEnd(4, 4), 0); assert.equal(pastEnd(0.9, 1), 0, 'boucle très courte : rien');
});
test('puce déjà pleine (dessin allégé) : 1,2 s de préparation au moins, seulement sur PC en décodage par la carte', () => {
  assert.equal(meetIn(200, true, true), 1200); assert.equal(meetIn(1400, true, true), 1750); assert.equal(meetIn(9000, true, true), 2000); assert.equal(meetIn(200, true, false), 700); assert.equal(meetIn(200, false, true), 300);
});
test('fin de boucle : une seconde de marge quand la puce est pleine, 0,4 s sinon ; jamais plus d’un tiers d’une boucle courte', () => {
  assert.equal(pastEnd(3.5, 4), 0); assert.ok(Math.abs(pastEnd(3.5, 4, 1) - 0.5) < 1e-9); assert.equal(pastEnd(2.9, 4, 1), 0); assert.equal(pastEnd(1.2, 2, 1), 0); assert.ok(pastEnd(1.5, 2, 1) > 0); assert.ok(Math.abs(pastEnd(3.7, 4) - 0.3) < 1e-9);
});
test('départ : on attend la principale qui vient de caler, deux secondes en tout au plus ; en avance ou inconnue, on part', () => {
  assert.ok(Math.abs(waitMore(0, 0.8, 4) - 0.8) < 1e-9); assert.ok(Math.abs(waitMore(0.5, 0.8, 4) - 0.3) < 1e-9); assert.equal(waitMore(0.8, 0.5, 4), 0); assert.equal(waitMore(0, NaN, 4), 0); assert.equal(waitMore(0, 0.03, 4), 0);
  assert.equal(waitMore(0, 5, 60), 2); assert.ok(Math.abs(waitMore(0, 1, 60, 1.5) - 0.5) < 1e-9); assert.equal(waitMore(0, 1, 60, 2), 0); assert.ok(Math.abs(waitMore(3.8, 0.2, 4) - 0.4) < 1e-9, 'par-dessus la fin de la boucle');
});
