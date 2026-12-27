import test from 'node:test'; import assert from 'node:assert/strict';
import { Reprise, toClose, DELAYS, HEALTHY_MS } from '../js/reprise.js';
import { usable, RELIEF_MAX_AGE } from '../js/relief.js';
import { gpuStopped, cautious, LIMIT, WINDOW_MS } from '../electron/incidents.js';

test('vidéo en erreur : rouverte vite, puis de plus en plus rarement, oubliée quand elle rejoue', () => {
  const r = new Reprise(); let now = 1000;
  for (const d of [...DELAYS, DELAYS.at(-1)]) { r.fail('a', now); r.fail('a', now + 1); assert.equal(r.due('a', now + d - 1), false); now += d; assert.equal(r.due('a', now), true); r.opened('a'); assert.equal(r.due('a', now), false); }
  r.plays('a', now); r.plays('a', now + HEALTHY_MS + 1); assert.equal(r.size, 0);
  r.fail('b', 0); r.plays('b', 99999); assert.equal(r.size, 1, 'encore en erreur : pas oubliée');
});
test('vidéos inutiles : une seule génération gardée, les jamais prêtes fermées tout de suite', () => {
  const idle = Array.from({ length: 30 }, (_, i) => ({ id: 'v' + i, used: 10000 - Math.floor(i / 6) * 300 - 150, ready: true })), out = toClose(idle, 6, 10000);
  assert.equal(out.length, 24); assert.ok(!out.includes('v0') && !out.includes('v5') && out.includes('v6'));
  assert.deepEqual(toClose([{ id: 'x', used: 9800, ready: false }], 6, 10000), ['x']);
  assert.deepEqual(toClose([{ id: 'x', used: 9950, ready: false }, { id: 'y', used: 9000, ready: true }], 1, 10000), []);
  assert.deepEqual(toClose([{ id: 'y', used: 8400, ready: true }], 1, 10000), ['y']);
});
test('image de secours : jamais une image retirée, ni un noir, ni une vieille photo', () => {
  const s = { at: 1000, sig: 'a' };
  assert.equal(usable(s, 'a', false, 2000), true); assert.equal(usable(s, 'b', false, 2000), false); assert.equal(usable(s, 'a', true, 2000), false);
  assert.equal(usable(s, 'a', false, 1001 + RELIEF_MAX_AGE), false); assert.equal(usable(null, 'a', false, 0), false);
});
test('arrêts répétés du moteur graphique : prudence au lancement suivant, jamais contre un choix fait à la main', () => {
  const l = []; for (let i = 1; i <= LIMIT; i++) assert.equal(gpuStopped(l, i * 1000), i === LIMIT);
  assert.equal(gpuStopped(l, 5000), false, 'une seule annonce'); assert.equal(gpuStopped(l, 5000 + 2 * WINDOW_MS), false); assert.equal(l.length, 1);
  assert.equal(cautious({ gpuPrudence: { version: '1' } }, '1'), true); assert.equal(cautious({ gpuPrudence: { version: '1' } }, '2'), false);
  assert.equal(cautious({ gpuPrudence: { version: '1' }, hwDecode: true }, '1'), false); assert.equal(cautious({}, '1'), false);
});

test('rafale : seules les vidéos arrêtées à l’instant restent ouvertes', () => {
  assert.deepEqual(toClose([{ id: 'a', used: 9900, ready: true }, { id: 'b', used: 9850, ready: true }, { id: 'c', used: 9600, ready: true }], 0, 10000, 300), ['c']);
});
test('clip « enchaîner » : une seule fin par lancement, même après une reconstruction du moteur', async () => {
  const { Engine } = await import('../js/engine.js'), e = Object.create(Engine.prototype), n = []; e.onEnded = id => n.push(id);
  e.finished('a', 1000); e.finished('a', 1000); e.finished('b', 1000); e.finished('a', 2000); assert.deepEqual(n, ['a', 'b', 'a']);
});
