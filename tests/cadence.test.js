/* Cadence de dessin des sorties : allégée seulement quand il le faut, et jamais de va-et-vient pendant une lecture. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Cadence, atRisk, lateAfter, slowRate } from '../js/cadence.js';

const XE = 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)';
const vid = (o = {}) => ({ id: 'a', frames: 0, playing: true, starved: false, ...o });
/** Dessins faits en une seconde sur un écran de `hz`. */
const draws = (c, hz, from = 100000) => { let n = 0; for (let i = 0; i < hz; i++) if (c.due(from + i * 1000 / hz)) n++; return n; };

test('ordinateurs concernés : puce Intel sous Windows, décodage par la carte graphique', () => {
  assert.equal(atRisk(XE, { hwDecode: true }), true);
  assert.equal(atRisk(XE, undefined), true);                                  // navigateur : réglage inconnu
  assert.equal(atRisk(XE, { hwDecode: false }), false);
  assert.equal(atRisk('ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Direct3D11 vs_5_0 ps_5_0, D3D11)', { hwDecode: true }), false);
  assert.equal(atRisk('ANGLE (Intel, Intel(R) Iris(R) Xe Graphics, OpenGL 4.5.0)', { hwDecode: true }), false);
  assert.equal(atRisk('ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Max)', { hwDecode: true }), false);
  assert.equal(atRisk('', undefined), false);
});
test('ordinateur non concerné : jamais allégé', () => {
  const c = new Cadence(false); c.other('salle', 0);
  for (let t = 0; t < 3000; t += 100) assert.equal(c.watch(t, [vid({ starved: true })]), null);
  assert.equal(draws(c, 60), 60);
});
test('une sortie : 60 tant que les vidéos avancent, 30 dès qu’une vidéo se fige avec ses données', () => {
  const c = new Cadence(true);
  for (let t = 0; t < 3000; t += 100) assert.equal(c.watch(t, [vid({ frames: t, starved: true })]), null);
  assert.equal(draws(c, 60), 60);
  let why = null, at = 0; for (let t = 3000; !why && t < 5000; t += 100) { why = c.watch(t, [vid({ frames: 2900, starved: true })]); at = t; }
  assert.equal(why, 'vidéo figée'); assert.ok(at <= 3500, 'repéré à ' + at);
  assert.equal(draws(c, 60), 30);
});
test('une sortie, deux vidéos : allégé tout de suite, sans attendre un gel', () => {
  const c = new Cadence(true);
  assert.equal(c.watch(0, [vid(), vid({ id: 'b', playing: false })]), null);
  assert.equal(c.watch(100, [vid(), vid({ id: 'b' })]), 'plusieurs vidéos'); assert.equal(draws(c, 60), 30);
});
test('vidéo en pause, ou qui attend le disque : pas un gel', () => {
  const c = new Cadence(true);
  for (let t = 0; t < 3000; t += 100) assert.equal(c.watch(t, [vid({ playing: false, starved: true }), vid({ id: 'b' })]), null);
});
test('deux sorties : allégé dès qu’une vidéo joue, pas pour des textes ou des effets', () => {
  const c = new Cadence(true); c.other('salle', 0);
  assert.equal(c.watch(100, []), null);
  assert.equal(c.watch(200, [vid()]), 'plusieurs sorties');
  const seul = new Cadence(true); seul.other('salle', 0); seul.other('salle', null);
  assert.equal(seul.watch(200, [vid()]), null);                               // l'autre sortie vient d'être fermée
  const vieux = new Cadence(true); vieux.other('salle', 0);
  assert.equal(vieux.watch(5000, [vid()]), null);                             // … ou ne répond plus
});
test('écran retour sans vidéo : allégé dès que le mur en joue une, 60 sinon, et retour à 60 dix secondes après', () => {
  const c = new Cadence(true); c.other('main', 0, false);
  assert.equal(c.watch(100, []), null);                                       // le mur n'affiche que des textes
  c.other('main', 200, true); assert.equal(c.watch(300, []), 'vidéo sur une autre sortie'); assert.equal(draws(c, 60), 30);
  for (let t = 1000; t <= 30000; t += 1000) { c.other('main', t, true); assert.equal(c.watch(t + 50, []), null); }
  c.other('main', 30500, false); assert.equal(c.watch(40000, []), null); assert.equal(c.slow, true);
  assert.equal(c.watch(40100, []), 'plus de vidéo'); assert.equal(c.slow, false);
});
test('sortie fermée, ou muette (plantée, plus aucune nouvelle) pendant une vidéo : retour à 60', () => {
  const ferme = new Cadence(true); ferme.other('main', 0, true); ferme.watch(100, []); ferme.other('main', null);
  assert.equal(ferme.watch(10200, []), 'plus de vidéo');
  const plante = new Cadence(true); plante.other('main', 0, true); for (let t = 100; t <= 2900; t += 100) plante.watch(t, []);
  assert.equal(plante.watch(12900, []), 'plus de vidéo');
});
test('fenêtre de la régie : 30 tant qu’une des sorties joue, interrogée à chaque image', () => {
  const c = new Cadence(true); let n = 0, changes = 0; c.other('main', 0, false); c.other('retour', 0, false);
  for (let i = 0; i < 300; i++) { const t = i * 1000 / 60; if (i % 60 === 0) { c.other('main', t, i >= 60); c.other('retour', t, false); } if (c.watch(t, [])) changes++; if (c.due(t)) n++; }
  assert.equal(changes, 1); assert.ok(Math.abs(n - 180) <= 1, n + ' dessins');        // 60 la 1re seconde, puis 4 s à 30
});
test('ordinateur non concerné : une vidéo sur une autre sortie n’y change rien', () => {
  const c = new Cadence(false); c.other('main', 0, true); assert.equal(c.watch(100, []), null); assert.equal(c.slow, false);
});
test('reste allégé pendant toute la lecture ; revient à 60 dix secondes après la dernière vidéo', () => {
  const c = new Cadence(true); c.other('salle', 0); c.watch(0, [vid()]);
  for (let t = 100; t <= 60000; t += 100) assert.equal(c.watch(t, [vid({ frames: t })]), null);
  assert.equal(c.watch(69000, []), null); assert.equal(c.slow, true);
  assert.equal(c.watch(70100, []), 'plus de vidéo'); assert.equal(draws(c, 60), 60);
});
test('retour à 60 : encore annoncé allégé deux secondes, le temps que la moyenne remonte', () => {
  const c = new Cadence(true); assert.equal(c.announced(0), false);
  c.other('salle', 0); c.watch(0, [vid()]); assert.equal(c.announced(100), true);
  c.watch(10000, []); assert.equal(c.slow, false); assert.equal(c.announced(12000), true); assert.equal(c.announced(13000), false);
});
test('fondu d’une vidéo à l’autre sur une seule sortie : allégé, sans revenir à 60 ensuite', () => {
  const c = new Cadence(true); assert.equal(c.watch(0, [vid()]), null);
  assert.equal(c.watch(100, [vid(), vid({ id: 'b' })]), 'plusieurs vidéos'); assert.equal(c.watch(20000, [vid({ id: 'b' })]), null); assert.equal(c.slow, true);
});
test('un seul rafraîchissement manqué compte comme une saccade, allégé ou non', () => {
  assert.ok(50 > lateAfter(33.3, true)); assert.ok(60 > lateAfter(40, true)); assert.ok(33.3 > lateAfter(16.7, false));
  assert.ok(33.4 < lateAfter(33.3, true)); assert.ok(41.7 < lateAfter(34.7, true));     // 144 Hz : 7 ms de plus ne se voient pas
});
test('rythme allégé régulier selon l’écran', () => {
  assert.equal(slowRate(60), 30); assert.equal(slowRate(50), 25); assert.equal(slowRate(0), 25); assert.equal(slowRate(30), 30);
  for (const hz of [30, 50, 60, 120, 144]) { const c = new Cadence(true); c.slow = true; assert.ok(Math.abs(draws(c, hz) - slowRate(hz)) <= 1, hz + ' Hz'); }
});
