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
/** Trois sorties (ou n), une image par 100 ms : f(t) rend { v: vidéos en plus de l'état, pertes: part d'images perdues à 60, autres: charge des autres }. Images gardées = au plus les dessins faits. */
const suite = (duree, f, { n = 3, init } = {}) => {
  const c = new Cadence(true, { lastResort: true, budget: 290e6 }), J = [], K = new Map(); let lent = 0; init?.(c);
  for (let t = 0; t < duree * 1000; t += 100) {
    const e = f(t / 1000, c); c.mix = e.mix ?? 'x'; for (let i = 1; i < n; i++) c.other('s' + i, t, i === 1, false, i === 1 ? e.autres || 0 : 0);
    const L = (e.v || [{}]).map(o => { const v = { id: 'a', rate: 30, ahead: true, load: 62e6, ...o }, k = K.get(v.id) || { f: 0, k: 0 }, d = c.deep ? 15 : c.slow ? 30 : 60; if (!v.seeking && !v.gel) { k.f += v.rate / 10; k.k += Math.min(v.rate, d) / 10 * (c.slow ? 1 : 1 - (o.pertes ?? e.pertes ?? 0)); } K.set(v.id, k); return vid({ ...v, frames: k.f, kept: k.k }); });
    const w = c.watch(t, L); if (w) J.push({ t: t / 1000, slow: c.slow, w }); if (c.slow) lent += 0.1;
  } return { J, lent, c };
};
const colonnes = (s, f) => t => ({ mix: 'c' + Math.floor(t / s), ...f(t) });
test('trois sorties : 30 dès la première seconde de pertes ; deux sorties : trois secondes comme avant', () => {
  const mal = t => ({ pertes: t >= 5 ? 0.25 : 0 }), trois = suite(20, mal), deux = suite(20, mal, { n: 2 });
  assert.equal(trois.J[0].w, 'premières images perdues'); assert.ok(trois.J[0].t <= 7.2, String(trois.J[0].t)); assert.equal(deux.J[0].w, 'trop d’images perdues'); assert.ok(deux.J[0].t >= 7.5);
});
test('trois sorties, vraie surcharge : jamais de retour à 60 en pleine lecture ; aux colonnes suivantes, essais de plus en plus rares, un toutes les dix minutes au moins', () => {
  const fixe = suite(7200, () => ({ pertes: 0.25 })); assert.equal(fixe.J.length, 1, JSON.stringify(fixe.J));
  for (const s of [5, 20]) { const x = suite(7200, colonnes(s, () => ({ pertes: 0.25 }))), L = x.J.filter(y => y.slow).map(y => y.t), e = L.slice(1).map((y, i) => y - L[i]); assert.ok(7200 - x.lent < 150, `colonne toutes les ${s} s : ${7200 - x.lent} s à 60`); assert.ok(Math.max(...e) > 500 && Math.max(...e) < 660, String(e)); }
});
test('trois sorties, dessin irrégulier retenu dix minutes : ce délai ne remonte pas à 60 en pleine lecture', () => {
  const x = suite(1300, t => ({ mix: t < 1000 ? 'lourd' : 'leger' }), { init: c => { c.irregular = (o => function (now, p) { this.pace.bad = this.mix === 'lourd' && !this.slow ? 9 : 0; return o.call(this, now, p); })(c.irregular); } });
  assert.deepEqual(x.J.map(y => [y.slow, y.t < 1 || (y.t > 1000 && y.t < 1005)]), [[true, true], [false, true]], JSON.stringify(x.J));
});
test('trois sorties, un accroc isolé, même sur une charge proche de la limite : retour à 60 à la colonne suivante', () => {
  for (const load of [62e6, 249e6]) { const x = suite(1800, colonnes(40, t => ({ v: [{ load }], pertes: t >= 20 && t < 20.3 ? 0.9 : 0 }))); assert.ok(x.lent > 15 && x.lent < 30, `${load} : ${x.lent} s`); }
  const x = suite(3600, colonnes(20, t => ({ pertes: t % 100 >= 50 && t % 100 < 50.3 ? 0.9 : 0 }))); assert.ok(x.lent < 3600 * 0.4, `accrocs toutes les 100 s : ${x.lent} s à 30 sur 3600`);
});
test('trois sorties, retour de 15 à 60 : le temps passé à 15 ne compte pas comme des pertes', () => {
  for (let d = 0; d < 1000; d += 100) { const x = suite(60, t => ({ autres: t < 20 + d / 1000 ? 600e6 : 0 })); assert.ok(x.J.some(y => y.slow) && !x.J.some(y => y.w === 'premières images perdues'), JSON.stringify(x.J)); assert.equal(x.c.slow, false); }
});
test('trois sorties : une vidéo qui s’efface, s’ouvre, attend l’heure du départ ou se déplace ne donne pas l’alerte rapide', () => {
  const rien = (nom, f) => assert.deepEqual(suite(40, f).J, [], nom);
  rien('s’efface après avoir joué', t => ({ v: [{}, ...(t < 21.5 ? [{ id: 'b', leaving: t >= 20, pertes: t >= 20 ? 0.6 : 0 }] : [])] }));
  for (const s of [0.6, 1, 1.3, 2]) { rien(`sans image pendant ${s} s`, t => ({ v: [{}, ...(t >= 10 ? [{ id: 'b', gel: t < 10 + s }] : [])] })); rien(`retenue ${s} s jusqu’au départ`, t => ({ v: [{}, ...(t >= 10 ? [{ id: 'b', gel: t >= 10.4 && t < 10.4 + s, ahead: !(t >= 10.4 && t < 10.4 + s) }] : [])] })); }
  rien('déplacement', t => ({ v: [{ seeking: t >= 10 && t < 10.4, pertes: t >= 10.4 && t < 10.8 ? 0.6 : 0 }] }));
  rien('l’ancienne colonne cale pendant que la suivante s’ouvre', t => { const k = Math.floor(t / 10), x = t % 10; return { v: [{ id: 'c' + k, gel: x < 0.8 }, ...(k && x < 1.3 ? [{ id: 'c' + (k - 1), leaving: x >= 0.8, pertes: 0.5 }] : [])] }; });
});
test('trois sorties : pause commune du dessin, pas d’alerte', () => {
  assert.deepEqual(suite(40, (t, c) => { c.breath = t >= 10 && t < 11.2; return { pertes: c.breath ? 0.9 : 0 }; }).J, []);
});
/** Trois sorties qui se parlent (messages 100 ms plus tard) : f(sortie, t) → { mix, load, pertes, pause, irregulier }. Rend le temps passé allégé, par sortie, et les changements. */
const trio = (duree, f) => {
  const C = [0, 1, 2].map(() => new Cadence(true, { lastResort: true, budget: 290e6 })), K = [0, 0, 0].map(() => ({ f: 0, k: 0 })), lent = [0, 0, 0], J = []; let msg = [];
  C.forEach((c, i) => { c.irregular = (o => function (now, p) { this.pace.bad = !this.slow && f(i, now / 1000).irregulier ? 9 : 0; return o.call(this, now, p); })(c.irregular); });
  for (let t = 0; t < duree * 1000; t += 100) {
    for (const m of msg) C.forEach((c, i) => { if (i !== m.i) c.other('s' + m.i, t, ...m.a); }); msg = [];
    C.forEach((c, i) => { const e = f(i, t / 1000); c.mix = e.mix; const k = K[i], joue = e.load > 0 && !e.pause; if (joue) { k.f += 3; k.k += 3 * (c.slow ? 1 : 1 - (e.pertes || 0)); }
      const w = c.watch(t, e.load ? [vid({ id: e.mix, rate: 30, ahead: true, load: e.load, playing: joue, pause: !!e.pause, frames: k.f + 100, kept: k.k + 100 })] : []); if (w) J.push([i, t / 1000, c.slow, w]); if (c.slow) lent[i] += 0.1; msg.push({ i, a: [joue, c.level, c.asked || 0, c.mix, 0, 0, !!e.pause && e.load > 0] }); });
  } return { lent, J };
};
test('trois sorties, dont une au contenu fixe : elle ne garde pas les murs à 30 quand les colonnes redeviennent légères', () => {
  const col = t => 'm' + Math.floor(t / 20);
  const cas = { 'accroc sur la vidéo de repos': (i, t) => (i === 2 ? { mix: 'repos', load: 62e6, pertes: t >= 30 && t < 30.3 ? 0.9 : 0 } : { mix: col(t), load: 62e6 }),
    'mur lourd une minute': (i, t) => (i === 2 ? { mix: 'repos', load: 62e6, pertes: t < 60 ? 0.3 : 0 } : { mix: col(t), load: 62e6 }),
    'dessin irrégulier pendant cinq colonnes': (i, t) => (i === 2 ? { mix: 'chrono', load: 0, irregulier: t < 100 } : { mix: col(t), load: 62e6 }) };
  for (const [nom, f] of Object.entries(cas)) { const x = trio(1800, f); assert.ok(x.lent[0] > 5 && x.lent[0] < 260, `${nom} : ${x.lent.map(Math.round)}`); }
});
test('trois sorties, accroc juste avant une longue colonne légère : elle repasse à 60', () => {
  const x = trio(1800, (i, t) => ({ mix: t < 30 ? 'a' : 'b', load: 62e6, pertes: i === 0 && t >= 27 && t < 27.3 ? 0.9 : 0 })); assert.ok(x.lent[0] > 2 && x.lent[0] < 30, String(x.lent));
});
test('trois sorties, contenu lourd mis en pause, même après dix minutes : pas de retour à 60 en pleine lecture à la reprise', () => {
  for (const quoi of ['pertes', 'irregulier']) for (const [a, b] of [[100, 105], [700, 702], [700, 730]]) { const x = trio(900, (i, t) => ({ mix: 'lourd', load: 62e6, pause: t >= a && t < b, [quoi]: quoi === 'pertes' ? 0.3 : i === 0 && t >= 5 })), r = x.J.filter(y => !y[2]); assert.deepEqual(r, [], `${quoi}, pause de ${a} à ${b} s`); }
});
test('trois sorties, alerte donnée par un écran retour sans vidéo (chrono), murs en pause après dix minutes : pas de retour à 60', () => {
  for (const [a, b] of [[700, 702], [700, 730]]) { const x = trio(900, (i, t) => (i === 2 ? { mix: 'chrono', load: 0, irregulier: t >= 5 } : { mix: 'lourd', load: 62e6, pause: t >= a && t < b })); assert.deepEqual(x.J.filter(y => !y[2]), [], `pause de ${a} à ${b} s`); }
});
test('trois sorties, petit clip en boucle à côté : l’alerte rapide marche quand même', () => {
  const x = suite(20, t => ({ v: [{ pertes: t >= 5 ? 0.25 : 0 }, { id: 'logo', ahead: t % 2 < 1, fin: t % 2 >= 0.8, load: 1e6 }] })); assert.equal(x.J[0]?.w, 'premières images perdues'); assert.ok(x.J[0].t <= 7.2);
});
test('une alerte rapide n’efface pas une vraie saturation retenue dix minutes', () => {
  const x = suite(60, t => ({ mix: t < 30 ? 'a' : t < 40 ? 'a2' : 'b', v: [{ load: t < 40 ? 62e6 : 249e6 }], pertes: t >= 5 && t < 5.3 ? 0.9 : 0 }), { init: c => c.limits.set(1, { load: 249e6, at: 0, forget: 600000 }) });
  assert.equal(x.J.find(y => y.t > 38 && y.slow)?.w, 'charge déjà trop lourde', JSON.stringify(x.J));
});
