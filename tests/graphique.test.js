/* Réglages graphiques Windows (electron/graphique.js) et cadence qui en dépend (js/cadence.js). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GFX_MODES, gfxModeOf, graphics } from '../electron/graphique.js';
import { Cadence, atRisk, previewRisk, budgetOf } from '../js/cadence.js';

const XE = 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)', RTX = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4050 Direct3D11 vs_5_0 ps_5_0, D3D11)';
test('Windows, décodage par la carte : sans attendre l’écran ; rien de neuf ailleurs', () => {
  const w = graphics({ platform: 'win32', mode: undefined, hw: true });
  assert.equal(w.fluide, true); assert.deepEqual(w.switches, [['disable-gpu-vsync']]);
  for (const x of [{ platform: 'darwin', mode: 'normal', hw: true }, { platform: 'win32', mode: 'normal', hw: false }, { platform: 'win32', mode: 'classique', hw: true }]) assert.deepEqual(graphics(x), { switches: [], fluide: false });
});
test('modes choisis à la main : leurs réglages seuls ; mode inconnu = normal', () => {
  for (const id of ['nodcomp', 'opengl', 'd3d12']) assert.deepEqual(graphics({ platform: 'win32', mode: id, hw: true }), { switches: GFX_MODES[id].sw, fluide: id === 'd3d12' });
  assert.equal(gfxModeOf('toString'), 'normal'); assert.equal(gfxModeOf('novsync'), 'normal'); assert.equal(gfxModeOf('opengl'), 'opengl');
});
test('ancien choix « sans synchronisation » (C) : gardé aussi quand le processeur décode', () => {
  assert.deepEqual(graphics({ platform: 'win32', mode: 'novsync', hw: false }), { switches: [['disable-gpu-vsync']], fluide: false });
  assert.deepEqual(graphics({ platform: 'win32', mode: 'novsync', hw: true }), { switches: [['disable-gpu-vsync']], fluide: true });
});
test('réglage fluide : la sortie n’est plus ralentie, seule la fenêtre de la régie l’est sur une puce Intel', () => {
  const d = { hwDecode: true, fluide: true };
  assert.equal(atRisk(XE, d), false); assert.equal(previewRisk(XE, d), true); assert.equal(previewRisk(RTX, d), false);
  assert.equal(atRisk(XE, { hwDecode: true }), true); assert.equal(previewRisk(XE, { hwDecode: true }), true);      // ancien décodeur : comme avant
  assert.equal(previewRisk(XE, { hwDecode: false }), false);
});
const FHD = 1920 * 1080 * 60;
/** Fait vivre une sortie : n vidéos Full HD à 60 dont `part` des images arrivent à temps, de t0 à t1. Rend les changements de rythme annoncés. */
const vivre = (c, t0, t1, n, part, o = {}) => { const r = []; for (let t = t0; t < t1; t += 100) { for (const [id, x] of Object.entries(o.autres || {})) c.other(id, t, true, x); const w = c.watch(t, Array.from({ length: n }, (_, i) => ({ id: `${n}-${i}`, playing: true, starved: !!o.fige, ahead: true, frames: o.fige ? 9 : t, kept: t * (o.fps || 60) / 1000 * part, rate: o.fps || 60, load: FHD }))); if (w) r.push(w); } return r; };
const neuf = () => new Cadence(true, { lastResort: true });

test('réglage fluide sur puce Intel : 60 tant que la puce suit, même avec quatre vidéos un peu justes ou deux sorties', () => {
  assert.deepEqual(vivre(neuf(), 1000, 30000, 4, 0.65, { autres: { s2: false } }), []);
});
test('puce saturée : 30 dès trois secondes à moins de la moitié des images, puis retour à 60 quand la colonne est plus légère', () => {
  const c = neuf(); assert.equal(vivre(c, 1000, 9000, 6, 0.25)[0], 'trop d’images perdues'); assert.equal(c.slow, true);
  assert.deepEqual(vivre(c, 9000, 60000, 6, 0.5), []);                                                    // même charge : reste à 30, pas de va-et-vient
  assert.deepEqual(vivre(c, 60000, 66000, 2, 1), ['charge plus légère']); assert.equal(c.slow, false);
  assert.deepEqual(vivre(c, 66000, 66900, 6, 1), []);                                                        // moins d'une seconde : un fondu, pas une charge
  assert.deepEqual(vivre(c, 66900, 68000, 6, 1), ['charge déjà trop lourde']);                            // la colonne lourde revient : 30 au bout d'une seconde
});
test('vidéos à 30 ou 25 : allégé seulement si elles affichent moins d’images que l’allègement n’en donnerait', () => {
  assert.equal(vivre(neuf(), 1000, 9000, 6, 0.83, { fps: 30 })[0], 'trop d’images perdues');                  // HP, 25/12 : 25 images sur 30
  assert.equal(vivre(neuf(), 1000, 9000, 6, 0.83, { fps: 25 })[0], 'trop d’images perdues');
  assert.deepEqual(vivre(neuf(), 1000, 30000, 4, 0.98, { fps: 30 }), []);                                    // quatre vidéos à 30 : la puce suit
  assert.deepEqual(vivre(neuf(), 1000, 30000, 4, 0.6, { fps: 10 }), []);                                     // vidéo lente : rien à gagner
  assert.deepEqual(vivre(neuf(), 1000, 30000, 2, 0.55, { fps: 60 }), []);                                    // 33 images par seconde : mieux que 30
});
test('vidéos bloquées : un accroc isolé laisse à 60, deux en dix secondes passent à 30', () => {
  const c = neuf(); c.nudged(1000); assert.deepEqual(vivre(c, 1000, 5000, 3, 1), []); c.nudged(20000); assert.deepEqual(vivre(c, 20000, 21000, 3, 1), []);
  c.nudged(21000); assert.deepEqual(vivre(c, 21000, 22000, 3, 1), ['vidéos bloquées plusieurs fois']);
  assert.deepEqual(vivre(neuf(), 1000, 4000, 1, 1, { fige: true }), ['vidéo figée']);
});
test('deux sorties : l’autre suit tout de suite, et les deux reviennent à 60 sans s’attendre l’une l’autre', () => {
  const c = neuf(); assert.deepEqual(vivre(c, 1000, 2000, 2, 1, { autres: { s2: true } }), ['autre sortie ralentie']); assert.equal(c.own, false);
  assert.deepEqual(vivre(c, 2000, 3000, 2, 1, { autres: { s2: false } }), ['charge plus légère']);
});

test('mur vidé après une saturation à deux sorties : retour à 60, sans attendre une prochaine vidéo', () => {
  const c = neuf(); vivre(c, 1000, 9000, 6, 0.25, { autres: { s2: false } }); assert.equal(c.slow, true); c.other('s2', null);
  assert.deepEqual(vivre(c, 9000, 14000, 0, 1), ['charge plus légère']); assert.equal(c.own, false);
});
test('même charge trop lourde pendant une heure : jamais d’essai à 60', () => {
  const c = neuf(); vivre(c, 1000, 9000, 6, 0.25); assert.deepEqual(vivre(c, 9000, 3600000, 6, 0.5), []); assert.equal(c.slow, true);
});
test('une sortie de plus sur une charge déjà trop lourde : reste à 30 ; relances du même instant = un seul accroc', () => {
  const c = neuf(); vivre(c, 1000, 9000, 6, 0.25); assert.deepEqual(vivre(c, 9000, 30000, 6, 0.5, { autres: { s2: false } }), []);
  const d = neuf(); for (let i = 0; i < 6; i++) d.nudged(1000 + i); assert.deepEqual(vivre(d, 1000, 5000, 6, 1), []);
});

const lourd = (n, fps, o = {}) => Array.from({ length: n }, (_, i) => ({ id: `${n}-${fps}-${i}`, playing: true, starved: false, ahead: true, frames: 9, kept: 9, rate: fps, load: 1920 * 1080 * fps, ...o }));
test('surcharge anticipée sur puce Intel : 30 dès le lancement, sans attendre les images perdues ; 60 pour ce qui passe', () => {
  const c = () => new Cadence(true, { lastResort: true, budget: budgetOf('ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11)') });
  assert.equal(c().watch(1000, lourd(6, 30)), 'charge trop lourde pour 60 images/s');
  assert.equal(c().watch(1000, lourd(4, 60)), 'charge trop lourde pour 60 images/s');
  assert.equal(c().watch(1000, lourd(4, 30)), null); assert.equal(c().watch(1000, lourd(2, 60)), null);
  assert.equal(c().watch(1000, [...lourd(4, 30), ...lourd(4, 25, { leaving: true })]), null);                // fondu : la colonne qui s'efface ne compte pas
  assert.equal(c().watch(1000, lourd(8, 10)), null);                                                        // vidéos lentes : rien à gagner
  const d = c(); d.other('s2', 1000, true, false, 3 * 1920 * 1080 * 30); assert.equal(d.watch(1000, lourd(3, 30)), 'charge trop lourde pour 60 images/s');      // deux sorties : la charge s'additionne
  const e = c(); e.watch(1000, lourd(6, 30)); assert.equal(e.watch(2000, lourd(2, 30)), null); assert.equal(e.watch(5100, lourd(2, 30)), 'charge plus légère');
  assert.equal(budgetOf('ANGLE (NVIDIA GeForce RTX 4050)'), Infinity); assert.equal(budgetOf('ANGLE (Intel(R) Arc(TM) A770)'), Infinity);
});

/** Six vidéos à 30 sur une sortie d'une puce Iris ; kept = part décodée à temps. */
const six = (o, t, { n = 6, kept = 1, rate = 30, leaving = false, px = 1920 * 1080 } = {}) => o.watch(t, Array.from({ length: n }, (_, i) => ({ id: 'v' + i, frames: Math.round(t / 1000 * rate * kept) + 10, kept: Math.round(t / 1000 * rate * kept), playing: true, starved: false, rate, ahead: true, leaving, load: px * rate })));
const iris = () => new Cadence(true, { lastResort: true, budget: budgetOf('ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11)') });
const dessins = o => { let n = 0; for (let t = 1e6; t < 1e6 + 1000; t += 1000 / 60) if (o.due(t)) n++; return n; };
test('HP, six vidéos sur deux sorties : 15 dessins par seconde tout de suite, sur les deux ; 30 puis 60 quand c’est plus léger', () => {
  const o = iris(), load = 6 * 1920 * 1080 * 30; let t = 1000; o.other('b', t, true, 0, load); six(o, t);
  assert.equal(o.deep, true); assert.equal(o.level, 2); const d = dessins(o); assert.ok(d >= 14 && d <= 16, String(d));
  const r = iris(); r.other('b', 1000, true, 2, load); r.watch(1000, []); assert.equal(r.deep, true, 'écran retour sans vidéo : suit');
  for (; t < 9000; t += 250) { o.other('b', t, false, 0, 0); six(o, t); } assert.equal(o.deep, false); assert.equal(o.slow, true); assert.equal(o.level, 1);      // une seule sortie à six vidéos : 30 suffit
  for (; t < 18000; t += 250) { o.other('b', t, false, 0, 0); six(o, t, { n: 2 }); } assert.equal(o.slow, false);
});
test('30 dessins par seconde encore trop lourds sans être prévus : 15 après trois secondes d’images perdues, et retenu pour la colonne suivante', () => {
  const o = iris(); let t = 1000; for (; t < 3000; t += 250) six(o, t, { n: 7 }); assert.equal(o.slow, true); assert.equal(o.deep, false);
  for (; t < 9000; t += 250) six(o, t, { n: 7, kept: 0.5 }); assert.equal(o.deep, true);
  for (; t < 13500; t += 250) six(o, t, { n: 2 }); assert.equal(o.deep, false);
  six(o, t, { n: 7 }); six(o, t + 250, { n: 7 }); assert.equal(o.deep, true, 'charge connue');
});
test('15 dessins par seconde : jamais pour des vidéos lentes, un fondu, une carte inconnue ou une charge qui tient', () => {
  for (const x of [{ n: 24, rate: 10, kept: 0.5 }, { n: 12, leaving: true }, { n: 6 }]) { const o = iris(); for (let t = 1000; t < 12000; t += 250) six(o, t, x); assert.equal(o.deep, false, JSON.stringify(x)); }
  const u = neuf(); for (let t = 1000; t < 12000; t += 250) six(u, t, { n: 12, kept: 0.5 }); assert.equal(u.deep, false);
});

test('un accroc isolé ne condamne pas la soirée : une vidéo figée ou un PC occupé un instant, puis retour à 30 et 60', () => {
  const o = iris(); let t = 1000; for (; t < 9000; t += 250) six(o, t, { n: 1, kept: 0.4 }); assert.equal(o.deep, false, 'une seule vidéo : jamais 15');
  let bas = 0; for (; t < 1600000; t += 250) { six(o, t, { n: 1 }); if (!o.slow) bas++; } assert.ok(bas > 100, 'revenue à 60');
  const p = iris(); t = 1000; for (; t < 9000; t += 250) six(p, t, { n: 5 }); for (; t < 14000; t += 250) six(p, t, { n: 5, kept: 0.5 }); assert.equal(p.deep, true);
  for (; t < 400000; t += 250) six(p, t, { n: 5 }); assert.equal(p.deep, false, '30 réessayé après cinq minutes'); assert.equal(p.slow, true);
});
test('une seule sortie très chargée : 30 d’abord, 15 seulement si des images sont perdues', () => {
  const o = iris(); let t = 1000; for (; t < 6000; t += 250) six(o, t, { n: 12 }); assert.equal(o.deep, false); for (; t < 12000; t += 250) six(o, t, { n: 12, kept: 0.5 }); assert.equal(o.deep, true);
});

test('4K lentes : trois sorties à 15 dès le lancement, deux à 30 (mesuré sur le HP) ; la régie passe alors ses aperçus à 10', () => {
  const k = 2 * 3840 * 2160 * 14, o = iris(), v = { n: 2, rate: 10, px: 3840 * 2160 };
  o.other('b', 1000, true, 0, k); six(o, 1000, v); assert.equal(o.deep, false); assert.equal(o.slow, true);
  o.other('b', 2000, true, 0, k); o.other('c', 2000, true, 0, k); six(o, 2000, v); assert.equal(o.deep, true);
  const r = new Cadence(true, { previews: true }); r.other('main', 1000, true, 2); r.watch(1000, []); const d = dessins(r); assert.ok(d >= 9 && d <= 11, String(d));
  r.other('main', 2000, true, 1); r.watch(2000, []); assert.ok(dessins(r) > 25, 'revenue à 30');
});

test('30 dessins par seconde, tout décodé mais des images non montrées : on reste à 30, descendre à 15 en montrerait encore moins (HP, deux 4K à 30)', () => {
  const o = iris(); o.asked = 0; for (let t = 1000; t < 15000; t += 250) o.watch(t, [0, 1].map(i => ({ id: 'v' + i, frames: Math.round(t / 1000 * 30), kept: Math.round(t / 1000 * 24), playing: true, starved: false, ahead: true, rate: 30, load: 3840 * 2160 * 30 })));
  assert.equal(o.slow, true); assert.equal(o.deep, false);
});

test('puce plus faible : la même charge resature à chaque essai, les essais s’espacent', () => {
  const o = iris(); let n = 0, k = 0, was = false; for (let t = 1000; t < 7.2e6; t += 250) { k += (o.slow ? 30 : 18) / 4; o.watch(t, [0, 1, 2].map(i => ({ id: 'v' + i, frames: Math.round(k), kept: Math.round(k), playing: true, starved: false, ahead: true, rate: 30, load: 1920 * 1080 * 30 }))); if (o.slow && !was) n++; was = o.slow; }
  assert.ok(n >= 2 && n <= 5, String(n));
});

/** Une vidéo Full HD à 30, légère, et des images affichées à `r` par seconde pendant `s` secondes. */
const irregulier = (c, t, s, r, mix = 'diapo,v') => { let why = null; c.mix = mix; for (let i = 0; i < s * 10; i++, t += 100) { for (let k = 0; k < r / 10; k++) c.due(t + k * 1000 / (r > 30 ? 60 : r)); why = c.watch(t, [{ id: 'v', frames: 100 + t / 33, kept: 100 + t / 33, rate: 30, playing: true, starved: false, ahead: true, load: 62e6 }]) || why; } return [t, why]; };
test('fenêtre qui ne suit plus l’écran avec une vidéo légère (diaporamas) : 30 réguliers, pour ce contenu seulement', () => {
  const c = iris(); let t = 1000, why;
  [t, why] = irregulier(c, t, 5, 60, 'v'); assert.equal(c.slow, false, 'fluide : on reste à 60');
  [t] = irregulier(c, t, 1, 40); assert.equal(c.slow, false, 'une seconde : simple accroc'); [t] = irregulier(c, t, 3, 60); assert.equal(c.slow, false);
  [t, why] = irregulier(c, t, 4, 40); assert.equal(c.slow, true); assert.match(why, /irrégulier/); assert.equal(c.level, 1, 'les autres sorties suivent');
  [t] = irregulier(c, t, 60, 60); assert.equal(c.slow, true, 'à 30 l’écran suit de nouveau : pas une raison de remonter');
  [t] = irregulier(c, t, 6, 60, 'v'); assert.equal(c.slow, false, 'autre contenu : retour à 60');
  [t, why] = irregulier(c, t, 0.3, 60); assert.equal(c.slow, true, 'le contenu lourd revient : 30 tout de suite');
});
test('dessin irrégulier sans aucune vidéo, ou écran à 30 Hz : rien ne change', () => {
  const c = iris(); c.mix = 'diapo'; for (let t = 1000; t < 12000; t += 100) { for (let k = 0; k < (t < 5000 ? 6 : 4); k++) c.due(t + k); c.watch(t, []); } assert.equal(c.slow, false);
  // Déjà irrégulier dès l'ouverture (un rafraîchissement sur trois manqué, jamais vu à 60) : reconnu quand même.
  const f = iris(); f.mix = 'x'; let n = 0; for (let t = 1000; t < 6000; t += 100 / 6) { if (n++ % 3 !== 2) f.due(t); if (n % 6 === 0) f.watch(t, [{ id: 'v', frames: n, kept: n, rate: 30, playing: true, starved: false, ahead: true, load: 62e6 }]); } assert.equal(f.slow, true);
  const e = iris(); let t = 1000; [t] = irregulier(e, t, 5, 30); [t] = irregulier(e, t, 5, 20); assert.equal(e.slow, false);
});
test('dessin irrégulier retenu pour le contenu de toutes les sorties : une colonne lourde ne garde pas les suivantes à 30', () => {
  const c = iris(); c.mix = 'chrono'; let t = 1000, n = 0; const passe = (s, hz, mix) => { for (const fin = t + s * 1000; t < fin;) { t += 1000 / 60; if (hz === 60 || n % 3 !== 2) c.due(t); if (n++ % 6 === 0) { c.other('main', t, true, false, 0, mix); c.watch(t, []); } } };
  passe(4, 60, 'legere'); assert.equal(c.slow, false); passe(4, 40, 'lourde'); assert.equal(c.slow, true); passe(6, 60, 'legere'); assert.equal(c.slow, false, 'colonne légère : retour à 60'); passe(1, 60, 'lourde'); assert.equal(c.slow, true, 'la lourde revient : 30 tout de suite');
});
test('sortie passée sur un écran à 30 ou 24 Hz : pas pris pour un dessin irrégulier ; vraie surcharge toujours vue', () => {
  for (const hz of [24, 30, 50]) for (const retard of [0, 0.1, 0.3, 1.2]) { const c = iris(); c.mix = 'x'; c.onScreen('pc'); let t = 1000, n = 0; const passe = (s, f) => { for (const fin = t + s * 1000; t < fin;) { t += 1000 / (f === 40 ? 60 : f); if (f !== 40 || n % 3 !== 2) c.due(t); if (n++ % 5 === 0) { c.other('main', t, true); c.watch(t, []); } } };
    passe(5, 60); c.onScreen('tele'); passe(retard, 60); passe(6, hz); assert.equal(c.slow, false, hz + ' Hz'); c.onScreen('pc'); passe(4, 60); assert.equal(c.slow, false); passe(4, 40); assert.equal(c.slow, true); }
});
test('mesure des dessins : rien ne s’accumule quand personne ne la lit (Mac, Lenovo, régie)', () => {
  for (const c of [new Cadence(false), new Cadence(true), new Cadence(true, { previews: true }), iris()]) { for (let t = 0; t < 60000; t += 16) c.due(t); assert.ok(c.pace.gaps.length <= 300, String(c.pace.gaps.length)); }
});
test('dessin irrégulier : le contenu des autres sorties, annoncé en retard, ne fait pas repasser le mur à 60', () => {
  for (const retard of [0, 100, 500, 1000]) {
    const S = ['main', 'salle', 'retour'].map(id => ({ id, c: iris() })); let t = 1000, n = 0; const file = [];
    const passe = (s, mix, joue, lourd) => { for (const x of S) x.c.mix = mix; const t0 = t; for (const fin = t + s * 1000; t < fin;) { t += 1000 / 60; n++;
      for (const x of S) { if (x.c.slow || !lourd || n % 3) x.c.due(t); if (n % 6 === 0) { x.c.watch(t, joue ? [{ id: 'v', frames: n, kept: n, rate: 30, playing: true, starved: false, ahead: true, load: 62e6 }] : []); file.push([t + retard, x.id, mix, joue, x.c.level, t0]); } }
      while (file.length && file[0][0] <= t) { const [, id, m, j, l, d] = file.shift(); for (const y of S) if (y.id !== id) y.c.other(id, t, j, l, 0, m, t - d); }
      if (joue && lourd && t - t0 > 1500) for (const x of S) assert.equal(x.c.slow, true, `${x.id}, retard ${retard} : à 60 après ${Math.round(t - t0)} ms`); } };
    passe(6, 'diapo', false, true); passe(12, 'diapo,v', true, true);                   // diaporamas déjà irréguliers, puis une vidéo par-dessus
    passe(6, 'leger,v', true, false); for (const x of S) assert.equal(x.c.slow, false, `${x.id}, retard ${retard} : colonne légère`);
  }
});
test('écran retour lourd et fixe, colonnes nouvelles sur le mur : 60 est de moins en moins réessayé (59 bascules avant) ; un retour léger ne garde jamais le mur à 30', () => {
  const suite = (lourd, N, s) => { const c = iris(); let t = 1000, n = 0, bascules = 0, avant = false; const etats = []; c.mix = 'retour';
    for (let k = 0; k < N; k++) { for (const fin = t + s * 1000; t < fin;) { t += 1000 / 60; if (c.slow || !lourd(k) || n % 3) c.due(t); if (n++ % 6 === 0) { c.other('main', t, true, false, 0, 'col' + k); c.watch(t, []); if (c.slow !== avant) { avant = c.slow; bascules++; } } } etats.push(c.slow); }
    return { bascules, etats }; };
  const a = suite(() => true, 30, 10); assert.ok(a.bascules <= 8, `${a.bascules} bascules`); assert.ok(a.etats.every(x => x));
  const b = suite(k => k % 2 === 0, 20, 10); assert.deepEqual(b.etats, b.etats.map((_, k) => k % 2 === 0), 'une colonne sur deux légère : à 60 à chaque fois');
});
test('colonne légère cliquée juste après l’alerte : elle repasse à 60, la lourde reste connue', () => {
  for (const clic of [0.3, 0.8, 1.3, 1.7]) for (const retard of [0, 0.5]) { const c = iris(); let t = 1000, n = 0, col = 'A', depuis = 0; c.mix = 'retour';
    const passe = (s, lourd, fin = () => false) => { for (const f = t + s * 1000; t < f && !fin();) { t += 1000 / 60; if (c.slow || !lourd || n % 3) c.due(t); if (n++ % 6 === 0) { c.other('main', t, true, false, 0, col, t - depuis); c.watch(t, []); } } };
    passe(6, false); const lance = x => { col = x; depuis = t; }; lance('B'); passe(9, true, () => c.slow); assert.equal(c.slow, true); passe(clic, true); const vrai = t; passe(retard, false); col = 'C'; depuis = vrai;
    passe(5, false); assert.equal(c.slow, false, `clic ${clic}, retard ${retard}`); passe(3, false); lance('B'); passe(0.3, true); assert.equal(c.slow, true, 'B toujours connue'); }
});
test('colonnes courtes, une sur deux lourde : le mur ne reste pas à 30 plus de deux minutes ensuite', () => {
  for (const s of [3, 4, 5, 6, 7, 10]) { const c = iris(); let t = 1000, n = 0, aT = 0, depuis; c.mix = 'retour';
    const passe = (k, s, lourd) => { depuis = t; let lent = 0; for (const f = t + s * 1000; t < f;) { t += 1000 / 60; if (c.slow) lent += 1 / 60; if (c.slow || !lourd || n % 3) c.due(t); if (n++ % 6 === 0) { c.other('main', t, true, false, 0, 'col' + k, t - depuis); c.watch(t, []); } } return lent; };
    for (let k = 0; k < 10; k++) passe(k, s, k % 2 === 0); aT = passe('fin', 700, false); assert.ok(aT < 120, `colonnes de ${s} s : ${Math.round(aT)} s à 30 ensuite`); }
});
test('écran retour sans vidéo : 15 dessins par seconde quand la puce est chargée, plein rythme sinon', () => {
  const c = iris(); c.calm = true; assert.ok(dessins(c) >= 59); c.slow = true; const n = dessins(c); assert.ok(n >= 14 && n <= 16, String(n)); assert.equal(c.announcedDeep(1e9), true); assert.equal(c.calmer(5000, false), true); assert.equal(c.announcedDeep(6000), true); assert.equal(c.announcedDeep(9000), false); assert.ok(dessins(c) >= 29);
});
