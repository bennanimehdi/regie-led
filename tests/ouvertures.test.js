/* File d'ouverture des vidéos (js/ouvertures.js). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ouvertures, Souffle } from '../js/ouvertures.js';

const K4 = 3840 * 2160;
/** Colonne de n vidéos lancée à t (les précédentes, de `px` pixels, fermées par chacune des `sorties`). Rend le nombre de vidéos ouvertes. */
const colonne = (o, t, n, { px = 0, sorties = 1 } = {}) => { let k = 0; for (let i = 0; i < n; i++) if (o.may(t + i)) { o.opened(t + i); k++; } for (let i = 0; i < n; i++) { o.closed(t + 50, px); for (let s = 1; s < sorties; s++) o.elsewhere(t + 50, px / 2073600 || 1); } return k; };

test('lancements normaux, un par seconde : jamais d’attente, même en 4K, avec 30 vidéos ou quatre sorties', () => {
  for (const [n, x] of [[6, {}], [30, {}], [3, { px: K4 }], [8, { px: K4 }], [3, { sorties: 4 }], [6, { px: K4, sorties: 4 }]]) {
    const o = new Ouvertures(); for (let t = 1000; t < 30000; t += 1000) assert.equal(colonne(o, t, n, x), n);
  }
});
test('de 14 vidéos à une seule : la nouvelle s’ouvre tout de suite', () => {
  const o = new Ouvertures(); colonne(o, 1000, 14); assert.equal(o.may(1200), true);
});
test('colonnes enchaînées toutes les 300 ms : les ouvertures sont freinées, puis reprennent d’elles-mêmes', () => {
  const o = new Ouvertures(); let opened = 0, t = 0;
  for (; t < 15000; t += 300) opened += colonne(o, t, 6);
  assert.ok(opened < 170 && opened > 60, String(opened));                      // 300 sans la file
  assert.equal(o.may(t + 2000), true);
});
test('rafale : une 4K compte pour quatre ; les fermetures d’une autre sortie comptent ; horloge reculée : jamais bloquée', () => {
  const rafale = () => { const o = new Ouvertures(); for (const t of [0, 300]) o.opened(t); return o; };
  const a = rafale(); assert.equal(a.may(900), true); for (let i = 0; i < 3; i++) a.closed(700, K4); assert.equal(a.may(900), false); assert.equal(a.may(-5000), true);
  const b = rafale(), c = new Ouvertures(); c.onClosed = n => b.elsewhere(700, n); for (let i = 0; i < 12; i++) c.closed(700);
  assert.equal(b.may(900), false); b.elsewhere(700, NaN); assert.equal(b.may(2800), true);
});
test('une colonne toutes les 800 ms sur deux sorties (HP, 25/12 : arrêts du moteur graphique) : freinée', () => {
  const o = new Ouvertures(); let n = 0; for (let t = 0; t < 24000; t += 800) n += colonne(o, t, 3, { sorties: 2 }); assert.ok(n < 90, String(n));
  const u = new Ouvertures(); let k = 0; for (let t = 0; t < 24000; t += 800) k += colonne(u, t, 3); assert.equal(k, 90);      // une seule sortie : jamais
});

test('une grande colonne longue à créer compte pour un seul lancement', () => {
  const g = new Ouvertures(); for (let i = 0; i < 6; i++) g.opened(1000 + i * 60); assert.equal(g.rounds.length, 1); g.opened(1700); assert.equal(g.rounds.length, 2);
});

/** Sorties qui enchaînent `cols` colonnes de n vidéos toutes les `pas` ms ; chaque vidéo se charge en `charge` ms. Comme la vraie : rien ne s'ouvre pendant une pause. */
const mur = ({ sorties = 2, pas, n = 3, cols = 40, charge = 200, px = 0, avant = null }) => {
  let t = 1e6; const O = Array.from({ length: sorties }, () => ({ g: new Ouvertures({ room: 1e9 }), s: new Souffle(), vues: [], col: -1, pret: 0, pauses: 0, was: false }));
  for (const o of O) o.g.onOpened = (m, taille) => O.forEach(p => { if (p !== o) p.g.openedElsewhere(t, m, taille); });
  for (const fin = t + pas * cols; t < fin; t += 10) {
    avant?.(t, O); const voulue = Math.floor((t - 1e6) / pas);
    O.forEach((o, i) => {
      const x = o.s.step(t, o.g, o.col === voulue && t >= o.pret); if (x === 'debut') O.forEach(p => { if (p !== o) p.s.follow(t); });
      const p = o.s.active(t); if (p && !o.was) o.pauses++; o.was = p; if (x === 'pause') return;
      if (o.col !== voulue && t % (pas) >= i * 10) { o.col = voulue; o.pret = t + charge; for (let k = 0; k < n; k++) o.g.opened(t); o.taille = px; }
      if (o.taille && t >= o.pret - 20) { for (let k = 0; k < n; k++) o.g.sized(t, px); o.taille = 0; }
      if (t >= o.pret && o.vues.at(-1)?.col !== o.col) o.vues.push({ col: o.col, t });
    });
  }
  return O;
};
test('rafale sur deux sorties : une pause par colonne, et le mur continue de montrer des colonnes', () => {
  for (const [pas, charge] of [[800, 80], [800, 250], [500, 150], [500, 250], [300, 150]]) for (const o of mur({ pas, charge, cols: 60 })) {
    const trous = o.vues.slice(1).map((v, i) => v.t - o.vues[i].t); assert.ok(o.pauses >= 8, `${pas}/${charge} : ${o.pauses} pauses`); assert.ok(Math.max(...trous) <= 2000, `${pas}/${charge} : ${Math.max(...trous)} ms sans nouvelle colonne`);
  }
});
test('aucune pause à un rythme normal, sur une colonne isolée très lourde, avec une seule sortie, ni après la rafale', () => {
  for (const c of [{ pas: 4000 }, { pas: 5000, n: 6 }, { pas: 5000, n: 6, sorties: 4 }, { pas: 10000, n: 13, cols: 10 }, { pas: 10000, n: 4, px: K4, cols: 10 }, { pas: 300, n: 6, px: K4, sorties: 1 }]) assert.equal(mur(c)[0].pauses, 0, JSON.stringify(c));
  const g = new Ouvertures(); let t = 1000; for (let i = 0; i < 10; i++, t += 500) g.openedElsewhere(t, 6); assert.ok(g.tired(t - 500)); g.breathed(t);
  for (let i = 0; i < 5; i++) { t += 4000; g.openedElsewhere(t, 6); assert.ok(!g.tired(t)); g.breathed(t); }
});
test('grandes vidéos : la taille connue après coup ne donne pas une 2e pause ; une 4K pèse quatre Full HD ; valeurs absurdes ignorées', () => {
  for (const o of mur({ pas: 2000, n: 2, px: K4, charge: 300, cols: 20 })) assert.ok(o.pauses >= 14 && o.pauses <= 20, String(o.pauses));
  const h = new Ouvertures(); h.opened(1000); h.sized(1000, K4); assert.equal(h.levelNow(1000), 4); h.openedElsewhere(1000, NaN); h.openedElsewhere(1000, 1e9); assert.equal(h.levelNow(1000), 4);
});
test('pause : annulée par un ordre urgent, oubliée si l’horloge recule, finie quand il ne reste qu’une sortie', () => {
  const g = { breathMs: 600, tired: () => true, breathed() {} }, s = new Souffle();
  assert.equal(s.step(1000, g, false), ''); assert.equal(s.step(1500, g, false), 'debut'); assert.equal(s.step(1600, g, true), 'pause'); s.cancel(); g.tired = () => false; assert.equal(s.step(1610, g, true), '');
  s.follow(2000); assert.equal(s.step(2000, g, true), 'pause'); assert.equal(s.step(-60000, g, true), ''); g.tired = () => true; assert.equal(s.step(-59990, g, true), 'debut');
  const o = new Ouvertures(); for (let t = 0; t < 5000; t += 500) o.openedElsewhere(t, 6); assert.ok(o.tired(4500)); o.alone(); assert.ok(!o.tired(4500));
});

test('très forte surcharge sur deux sorties : la colonne suivante attend 4 s après la précédente, jamais plus ; sans surcharge ou seule, rien', () => {
  const g = new Ouvertures(); g.openedElsewhere(1000, 1); g.opened(1000); g.heavy = true;
  assert.equal(g.may(1050), true, 'même colonne'); assert.equal(g.may(2000), false); assert.equal(g.may(4990), false); assert.equal(g.may(5000), true); assert.equal(g.may(-9000), true);
  g.heavy = false; assert.equal(g.may(2000), true); const s = new Ouvertures(); s.opened(1000); s.heavy = true; assert.equal(s.may(1800), true);
  // L'autre sortie seule vient d'ouvrir une colonne : celle-ci suit tout de suite, puis attend comme elle. Reprise ou calque remontré : jamais retardés, ne retardent rien.
  const p = new Ouvertures(); p.heavy = true; p.openedElsewhere(1000, 1); assert.equal(p.may(1300), true); assert.equal(p.may(2000), false); assert.equal(p.may(2000, true), true); p.opened(4000, true); assert.equal(p.may(5000), true);
});

test('très forte surcharge, colonnes toutes les 300 à 600 ms : une toutes les 4 s, la même sur les deux sorties', () => {
  for (const pas of [300, 400, 480, 600, 1000]) {
    let t = 1e6; const O = [0, 1].map(() => ({ g: new Ouvertures(), vues: [] })); O.forEach((o, i) => { o.g.heavy = true; o.g.onOpened = (n, x, col) => O[1 - i].g.openedElsewhere(t, n, x, col); o.g.sharedAt = t; });
    for (; t < 1e6 + 30000; t += 10) { const col = 1e6 + Math.floor((t - 1e6) / pas) * pas; O.forEach((o, i) => { if (t < col + i * 30 || o.vues.at(-1) === col) return; o.g.sharedAt = t; let n = 0; for (let k = 0; k < 6; k++) if (o.g.may(t, false, col)) { o.g.opened(t, false, col); n++; } if (n) { assert.equal(n, 6); o.vues.push(col); } }); }
    assert.ok(O[0].vues.length >= 7 && O[0].vues.length <= 9, `${pas} : ${O[0].vues.length}`); assert.deepEqual(O[0].vues, O[1].vues);
  }
});
