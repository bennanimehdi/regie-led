/* Tests sans dépendance : node tests/model.test.js */
import assert from 'node:assert/strict';
import * as M from '../js/model.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);

// Homographie : les 4 coins du carré unité arrivent sur les 4 coins du quadrilatère (rectangle, biais, trapèze).
for (const q of [
  [[0, 0], [1, 0], [1, 1], [0, 1]],
  [[100, 50], [740, 50], [740, 410], [100, 410]],
  [[10, 20], [300, 60], [280, 400], [-30, 350]],
  [[0, 0], [200, 30], [180, 160], [20, 200]],
]) {
  const h = M.squareToQuad(q), inv = M.invert3(h);
  [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v], i) => {
    const [x, y] = M.applyH(h, u, v);
    near(x, q[i][0], 1e-6); near(y, q[i][1], 1e-6);
    const [bu, bv] = M.applyH(inv, x, y);
    near(bu, u, 1e-6); near(bv, v, 1e-6);
  });
}

// sliceMatrix : le centre de la zone est à l'intérieur (w > 0), y compris pour une zone retournée.
const out = { w: 1920, h: 1080 };
for (const dst of [
  [[0, 0], [1920, 0], [1920, 1080], [0, 1080]],
  [[1920, 0], [0, 0], [0, 1080], [1920, 1080]],        // miroir
  [[500, 100], [500, 600], [200, 600], [200, 100]],    // quart de tour
]) {
  const m = M.sliceMatrix({ dst }, out.w, out.h);
  const b = M.quadBounds(dst);
  const [u, v, w] = M.applyH(m, (b.x + b.w / 2) / out.w, (b.y + b.h / 2) / out.h);
  assert.ok(w > 0); near(u, 0.5, 1e-6); near(v, 0.5, 1e-6);
}
assert.equal(M.sliceMatrix({ dst: [[0, 0], [0, 0], [0, 0], [0, 0]] }, 100, 100), null);

// Show par défaut et normalisation.
const d = M.defaultShow();
assert.equal(d.layers.length, 3);
for (const l of d.layers) assert.equal(d.cells[l.id].length, d.cols);
assert.equal(M.normalizeShow(null).layers.length, 3);
const n = M.normalizeShow({ layers: [{ id: 'a', name: 'A' }], cols: 3, clips: { x: { type: 'text' }, bad: null }, cells: { a: ['x', 'zzz'] }, cues: [{ layers: { a: 'x' } }], slices: [] });
assert.deepEqual(n.cells.a, ['x', null, null]);
assert.equal(n.clips.x.id, 'x'); assert.ok(!('bad' in n.clips));
assert.equal(n.layers[0].fx.bri, 1);
assert.equal(n.slices.length, 1);

// Nettoyage : un clip encore cité par le conducteur est conservé, les autres disparaissent.
n.cells.a[0] = null; n.clips.y = M.newClip('gen', { id: 'y' });
M.pruneClips(n);
assert.ok(n.clips.x); assert.ok(!n.clips.y);

// Places rapides : 3 places, clips inconnus ignorés, clip gardé au nettoyage.
assert.deepEqual(n.quick, [null, null, null]);
{
  const q = M.normalizeShow({ layers: [{ id: 'fond', name: 'Fond' }, { id: 'ecran', name: 'Écran', zone: 'z1' }, { id: 'logo', name: 'Logo', keep: true }, { id: 'fx', name: 'Effets' }],
    cells: {}, slices: [{ id: 'z1', src: { x: 0, y: 0, w: 10, h: 10 }, dst: [[0, 0], [1, 0], [1, 1], [0, 1]] }],
    clips: { a: { type: 'image' }, b: { type: 'image', zone: 'z1' }, v: { type: 'video' }, g: { type: 'gen' } }, quick: ['a', 'inconnu', 'b', 'a'] });
  assert.deepEqual(q.quick, ['a', null, 'b']);
  const on = { fond: { clipId: 'v' }, ecran: { clipId: 'v' }, logo: { clipId: 'g' }, fx: { clipId: 'g' } };
  assert.deepEqual(M.quickPlan(q, q.clips.a, on), { layer: 'fond', stop: ['ecran', 'fx'] });      // tout s'efface sauf le logo « Reste affiché »
  assert.deepEqual(M.quickPlan(q, q.clips.b, on), { layer: 'ecran', stop: [] });                  // affiche d'un seul écran : les autres continuent
  q.layers[0].mute = true;
  assert.equal(M.quickPlan(q, q.clips.a, {}).layer, 'fx');                                        // calque masqué : jamais choisi
  q.layers[0].mute = false;
  const high = q.layers.findIndex(l => l.id === 'fx'); q.layers[high].blend = 'normal'; q.layers[high].opacity = 1; q.clips.v.type = 'video';
  assert.equal(M.quickPlan(q, q.clips.b, { fx: { clipId: 'v' } }).layer, 'ecran');               // rien de libre au-dessus : faute de mieux
  q.layers.push({ ...q.layers[high], id: 'haut', zone: '' });
  assert.equal(M.quickPlan(q, q.clips.b, { fx: { clipId: 'v' } }).layer, 'haut');                // sinon au-dessus de la vidéo qui la cacherait
  q.layers.pop();
  q.clips.seul = { ...q.clips.v, id: 'seul' }; M.pruneClips(q, ['seul']); assert.ok(q.clips.seul);      // encore sur le mur : gardé
  M.pruneClips(q); assert.ok(!q.clips.seul &&q.clips.a && q.clips.b && !q.clips.v);
}

assert.deepEqual(M.hexToRgb('#ff0000'), [1, 0, 0]);
// Premier lancement (aucun show enregistré) : le show par défaut a bien sa sortie principale et une zone.
const fresh = M.normalizeShow(null);
assert.deepEqual(fresh.quick, [null, null, null]);                 // sans elles, la régie ne s'ouvrait plus au premier lancement
assert.equal(fresh.outputs.length, 1); assert.equal(fresh.outputs[0].id, 'main'); assert.ok(fresh.layers.length >= 1);

console.log('OK — modèle et géométrie');

{ // « Noir » et exception par sortie
  const show = { outputs: [{ id: 'main' }, { id: 'a' }, { id: 'b' }] }, live = M.emptyLive(), st = () => ['main', 'a', 'b'].map(i => M.isDark(live, i));
  live.blackout = true; assert.deepEqual(st(), [true, true, true]);
  M.setDark(show, live, 'a', false); assert.deepEqual(st(), [true, false, true]); assert.equal(live.blackout, true);
  M.setDark(show, live, 'a', true); assert.deepEqual([st(), live.dark], [[true, true, true], {}]);
  M.setDark(show, live, 'a', false); M.setDark(show, live, 'b', false); M.setDark(show, live, 'main', false);
  assert.deepEqual([st(), live.blackout, live.dark], [[false, false, false], false, {}]);       // tout rallumé une par une = plus de noir
  M.setDark(show, live, 'b', true); assert.deepEqual([st(), live.blackout], [[false, false, true], false]);
  assert.equal(M.isDark({ blackout: true }, 'x'), true);                                        // état d'une ancienne version, sans « dark »
}

{ // Régie rechargée : noir, exceptions, son coupé, pause et suite automatique sont retrouvés (registre G1, G2)
  const show = M.defaultShow(), id = Object.keys(show.clips)[0], l = show.layers[0].id; show.cues.push({ id: 'q', name: 'Q', layers: {}, fade: 0, auto: 5, sceneId: show.sceneId });
  const saved = { sceneId: show.sceneId, layers: { [l]: { clipId: id, t0: 5, pausedAt: 9 }, parti: { clipId: id, t0: 1 } }, blackout: true, dark: { main: false, supprimee: true }, mute: true, cue: 0, autoAt: 77, beat0: 3 };
  const r = M.restoreLive(show, JSON.parse(JSON.stringify(saved)));
  assert.deepEqual([r.blackout, r.dark, r.mute, r.cue, r.autoAt, r.beat0], [true, { main: false }, true, 0, 77, 3]);
  assert.deepEqual(Object.keys(r.layers), [l]); assert.equal(r.layers[l].pausedAt, 9);
  assert.equal(M.restoreLive(show, null).blackout, false); assert.equal(M.restoreLive(show, { ...saved, cue: 4 }).autoAt, undefined);
}
{ // Zone fusionnée ou supprimée : toutes les scènes, les clips et les sorties suivent (registre G6)
  const show = M.defaultShow(), [a, b] = Object.values(show.clips), sc = M.newScene(show); show.scenes.push(sc);
  sc.layers[0].zone = 'z'; a.zone = 'z'; a.frameZones = ['z', 'autre', 'y']; b.frameZones = ['z']; show.quick[0] = b.id; b.zone = 'z';
  const o = M.newOutput(show, 'D'); o.mode = 'zone'; o.zoneId = 'z'; show.outputs.push(o);
  const f = JSON.parse(JSON.stringify(show)); M.replaceZones(f, ['z', 'y'], 'n');
  assert.deepEqual([f.scenes[1].layers[0].zone, f.clips[a.id].zone, f.clips[a.id].frameZones, f.outputs[1].zoneId, f.outputs[1].mode], ['n', 'n', ['n', 'autre'], 'n', 'zone']);
  M.replaceZones(show, ['z']);
  assert.deepEqual([sc.layers[0].zone, a.zone, a.frameZones, b.frameZones, b.zone, o.zoneId, o.mode], ['', '', ['autre', 'y'], ['-'], 'all', '', 'comp']);
}
{ // Raccourci d'une scène disparue : supprimé, il agirait sinon dans toutes (M12r). Identifiants dangereux : remplacés partout. Suite auto bornée.
  const show = M.defaultShow(), l = show.layers[0], x = 'a"><img src=x>';
  show.keys = [{ code: 'F1', action: 'col', target: '1', scene: 'partie' }, { code: 'F2', action: 'col', target: '1', scene: show.sceneId }, { code: 'F3', action: 'black' }];
  show.clips[x] = { ...M.newClip('gen'), id: x }; show.cells[l.id][5] = x; show.cues.push({ id: 'q', layers: { [l.id]: x }, auto: 9e9 });
  const n = M.normalizeShow(JSON.parse(JSON.stringify(show))), nid = n.cells[l.id][5];
  assert.deepEqual(n.keys.map(k => k.code), ['F2', 'F3']);
  assert.ok(/^[\w-]+$/.test(nid) && n.clips[nid]?.id === nid && n.cues[0].layers[l.id] === nid && !JSON.stringify(n).includes('<img'));
  assert.equal(n.cues[0].auto, M.AUTO_MAX);
}
