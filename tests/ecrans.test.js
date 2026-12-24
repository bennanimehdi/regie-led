/* Changements d'écran : la sortie se recale une fois, sans jamais boucler (régie figée avec une télé HAIER, 18/12). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lostScreens, metricsMatter, sameRect, refitScheduler } from '../electron/ecrans.js';

/** Minuterie factice : on avance le temps à la main. */
function clock() {
  let now = 0, id = 0; const jobs = new Map();
  return { set: (f, ms) => { jobs.set(++id, { f, at: now + ms }); return id; }, clear: k => jobs.delete(k),
    run(ms) { const end = now + ms; for (;;) { const next = [...jobs].filter(([, j]) => j.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break; jobs.delete(next[0]); now = next[1].at; next[1].f(); } now = end; }, pending: () => jobs.size };
}

test('seules la taille et la mise à l\'échelle comptent', () => {
  assert.equal(metricsMatter(['workArea']), false);
  assert.equal(metricsMatter([]), false);
  assert.equal(metricsMatter(undefined), false);
  assert.equal(metricsMatter(['bounds', 'workArea']), true);
  assert.equal(metricsMatter(['scaleFactor']), true);
});
test('rectangles identiques ou non', () => {
  assert.equal(sameRect({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 0, y: 0, width: 1920, height: 1080 }), true);
  assert.equal(sameRect({ x: 0, y: 0, width: 1728, height: 1044 }, { x: 0, y: 0, width: 1920, height: 1080 }), false);
  assert.equal(sameRect(null, { x: 0 }), false);
});
test('le plein écran qui change la zone utile ne relance pas de recalage (la boucle du 18/12)', () => {
  const c = clock(); let runs = 0, onChange;
  // Comme sur le Mac : chaque recalage refait le plein écran, et macOS annonce deux changements de zone utile.
  const run = id => { runs++; onChange(id, ['workArea']); onChange(id, ['workArea']); };
  onChange = refitScheduler(run, 400, c);
  onChange(7, ['bounds']);                       // la télé change vraiment de taille
  c.run(10_000);
  assert.equal(runs, 1); assert.equal(c.pending(), 0);
});
test('même si macOS annonce une taille à chaque plein écran : la boucle s\'arrête dès que la sortie a la bonne taille', () => {
  const c = clock(), screenRect = { x: 0, y: 0, width: 1920, height: 1080 }; let win = { x: 0, y: 0, width: 1728, height: 1044 }, moves = 0, onChange;
  const run = id => { if (sameRect(win, screenRect)) return; moves++; win = { ...screenRect }; onChange(id, ['bounds', 'workArea']); onChange(id, ['bounds']); };
  onChange = refitScheduler(run, 400, c);
  onChange(7, ['bounds']);
  c.run(10_000);
  assert.equal(moves, 1); assert.equal(c.pending(), 0);
});
test('une rafale de changements = un seul recalage par écran, après le calme', () => {
  const c = clock(), done = [];
  const onChange = refitScheduler(id => done.push(id), 400, c);
  for (let i = 0; i < 50; i++) { onChange(1, ['bounds']); onChange(2, ['scaleFactor']); c.run(50); }
  assert.deepEqual(done, []);                    // ça bouge encore : on attend
  c.run(400);
  assert.deepEqual(done.sort(), [1, 2]);
});
test('écran débranché : signalé jusqu’à son retour ; sortie déplacée à la main, fermée ou jamais sortie du PC : rien', () => {
  const pc = { id: 1, label: 'PC' }, tele = { id: 2, label: 'HAIER' }, seen = new Map();
  assert.deepEqual(lostScreens(seen, [['main', pc]], [pc, tele], 1), {});              // jamais sortie du PC
  assert.deepEqual(lostScreens(seen, [['main', tele]], [pc, tele], 1), {});
  for (let i = 0; i < 3; i++) assert.deepEqual(lostScreens(seen, [['main', pc]], [pc], 1), { main: 'HAIER' });
  assert.deepEqual(lostScreens(seen, [['main', tele]], [pc, tele], 1), {});            // revenue
  assert.deepEqual(lostScreens(seen, [['main', pc]], [pc, tele], 1), {});              // glissée sur le PC, télé toujours là
  assert.deepEqual(lostScreens(seen, [['main', pc]], [pc], 1), {});                    // débrancher ensuite ne concerne plus la sortie
  lostScreens(seen, [['main', tele]], [pc, tele], 1); lostScreens(seen, [], [pc], 1); assert.deepEqual(lostScreens(seen, [['main', pc]], [pc], 1), {});      // fermée puis rouverte
});
