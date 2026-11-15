/* Aperçus recadrés : M.viewRect (node --test tests/viewrect.test.js) */
import assert from 'node:assert/strict';
import * as M from '../js/model.js';

const comp = { w: 1920, h: 1080 };
const zone = (x, y, w, h, extra = {}) => ({ id: 'z' + x + y, on: true, shape: 'rect', src: { x, y, w, h, rot: 0 }, ...extra });

// Pas d'écran : toute la composition.
assert.deepEqual(M.viewRect({ comp, slices: [] }), { x: 0, y: 0, w: 1920, h: 1080 });
// Un écran plein cadre : rien à recadrer.
assert.deepEqual(M.viewRect({ comp, slices: [zone(0, 0, 1920, 1080)] }), { x: 0, y: 0, w: 1920, h: 1080 });

// Le cas de Mehdi : écrans en bande au milieu d'une composition 16:9 → la vue ne garde que la bande (+ marge), sur toute la largeur.
{
  const r = M.viewRect({ comp, slices: [zone(0, 230, 440, 420), zone(440, 230, 1040, 420), zone(1480, 230, 440, 420), zone(0, 650, 1920, 210)] });
  assert.equal(r.x, 0); assert.equal(r.w, 1920);
  assert.ok(r.y > 150 && r.y < 230, `haut ${r.y}`);
  assert.ok(r.y + r.h > 860 && r.y + r.h <= 1080, `bas ${r.y + r.h}`);
  assert.ok(r.h < 850, `hauteur ${r.h}`);   // bande de 630 px + marges (noms des écrans)
}
// Les zones éteintes ne comptent pas.
{
  const r = M.viewRect({ comp, slices: [zone(100, 100, 300, 200), zone(0, 0, 1920, 1080, { on: false })] });
  assert.ok(r.w < 500 && r.h < 400, JSON.stringify(r));
}
// Écran tourné : ses coins tournés sont inclus ; la vue reste dans la composition.
{
  const r = M.viewRect({ comp, slices: [zone(800, 400, 400, 100, { src: { x: 800, y: 400, w: 400, h: 100, rot: 90 } })] });
  assert.ok(r.h > 380, `hauteur ${r.h}`);
  assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 1920 && r.y + r.h <= 1080);
}
