// Calculs du moteur qui ne demandent pas de carte graphique (docs/registre-bugs.md, B2, B8, Me7).
import test from 'node:test'; import assert from 'node:assert/strict';
import { nextHour, keepPlace } from '../js/model.js';
import { Cadence } from '../js/cadence.js';
const at = (j, h, m = 0) => new Date(2027, 0, j, h, m).getTime();
test('B2 : compte à rebours vers une heure, la bonne occurrence autour de minuit', () => {
  assert.equal(nextHour(at(1, 23), '00:30'), at(2, 0, 30));           // 23 h → 0 h 30 : dans une heure et demie, pas « terminé »
  assert.equal(nextHour(at(2, 0, 10), '23:50'), at(1, 23, 50));        // dépassé de 20 min : terminé, pas « 23:40:00 »
  assert.equal(nextHour(at(1, 10), '20:00'), at(1, 20)); assert.equal(nextHour(at(1, 21), '20:00'), at(1, 20));
  assert.equal(nextHour(at(2, 10), '20:00'), at(2, 20));               // exposition de plusieurs jours : le lendemain il recompte
});
test('B8 : vitesse changée, la position reste la même', () => {
  const L = { t0: 1000 }; keepPlace(L, 1, 2, 11000); assert.equal((11000 - L.t0) * 2, 10000); assert.equal(L.at, 1000); assert.equal(L.doux, L.t0);
  const P = { t0: 1000, pausedAt: 3000 }; keepPlace(P, 1, 0.5, 9000); assert.equal((3000 - P.t0) * 0.5, 2000);
  const Z = { t0: 1000 }; keepPlace(Z, 1, 0, 9000); assert.equal(Z.t0, 1000);
});
test('Me7 : les relances notées ne s’accumulent pas quand rien ne les relit', () => { const c = new Cadence(false); for (let i = 0; i < 5000; i++) c.nudged(i * 400); assert.ok(c.nudges.length <= 20); });
