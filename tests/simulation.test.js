// Le vrai moteur sur une horloge simulée (tests/aide/banc.mjs) : reprises, attente d'une colonne, départ à l'heure avec plusieurs sorties. Cas trouvés par la relecture du 26/12.
import test from 'node:test';
import assert from 'node:assert/strict';
import { T, run, Engine, show, clone } from './aide/banc.mjs';

const tick = (e, ms, pas = 16) => { for (let i = 0; i < ms; i += pas) { run(pas); if (e.gated) e.gate.sharedAt = Date.now(); e.frame(); } };
const moteur = (lourd = false) => { const e = new Engine({ role: 'output' }); e.gated = true; e.together = () => true; e.lagHere = () => 0; if (lourd) Object.defineProperty(e.gate, 'heavy', { get: () => true, set() {} }); return e; };
const src = (e, l) => e.sources.get(e.rt[l].cur.sid).src;
const { s, add } = show(0, ['l1', 'l2', 'l3', 'l4']);
for (const c of 'abc') { add(c + '1', {}); add(c + '2', {}); add(c + '3', { type: 'image' }); add(c + '4', {}); }
const col = (c, t0 = Date.now()) => ({ l1: { clipId: c + '1', t0 }, l2: { clipId: c + '2', t0 }, l3: { clipId: c + '3', t0 } });

test('reprise après une pause, plusieurs sorties : la vidéo repart où elle était, rien n’est sauté', () => {
  const e = moteur(); let L = { l1: { clipId: 'a1', t0: Date.now() } }; e.setState(s, { layers: L }); tick(e, 10000);
  L = clone(L); L.l1.pausedAt = Date.now(); e.setState(s, { layers: L }); tick(e, 5000); const v = src(e, 'l1').v, avant = v.currentTime; assert.ok(v.paused);
  L = clone(L); L.l1.t0 += Date.now() - L.l1.pausedAt; delete L.l1.pausedAt; const t = T.t; e.setState(s, { layers: L }); while (!v.on && T.t - t < 5000) tick(e, 16);
  assert.ok(T.t - t < 400, `repartie en ${T.t - t} ms`); assert.ok(Math.abs(v.currentTime - avant) < 0.5, `${avant} puis ${v.currentTime}`);
});
test('« Lecture à 30 s », plusieurs sorties : l’image est bien celle de 30 s', () => {
  const e = moteur(); e.setState(s, { layers: { l1: { clipId: 'a1', t0: Date.now() } } }); tick(e, 3000); const v = src(e, 'l1').v; v.log.length = 0;
  e.setState(s, { layers: { l1: { clipId: 'a1', t0: Date.now() - 30000 } } }); tick(e, 100); const saut = v.log.find(x => x[1] === 'seek'); assert.ok(Math.abs(saut[2] - 30) < 0.1, String(saut));
});
test('pause cliquée avant le départ à l’heure : l’image figée est celle de la pause', () => {
  const e = moteur(), t0 = Date.now() - 20000; e.setState(s, { layers: { l1: { clipId: 'a1', t0 } } }); tick(e, 600); const p = Date.now();
  e.setState(s, { layers: { l1: { clipId: 'a1', t0, pausedAt: p } } }); tick(e, 4000); const v = src(e, 'l1').v; assert.ok(v.paused); assert.ok(Math.abs(v.currentTime - (p - t0) / 1000) < 0.1, String(v.currentTime));
});
test('colonne en attente : le clip en pause sur le mur reste en pause', () => {
  const e = moteur(true); let L = col('a'); e.setState(s, { layers: L }); tick(e, 1500, 66);
  L = clone(L); for (const k in L) L[k].pausedAt = Date.now(); e.setState(s, { layers: L }); tick(e, 500, 66); const x = src(e, 'l1').v.currentTime;
  e.setState(s, { layers: col('b') }); tick(e, 1500, 66); assert.equal(e.rt.l1.cur.clipId, 'a1', 'la colonne attend'); assert.ok(src(e, 'l1').v.paused); assert.equal(src(e, 'l1').v.currentTime, x);
});
test('colonne en attente, puis un clip de plus : tout s’ouvre ensemble, avec son fondu', () => {
  const e = moteur(true); e.setState(s, { layers: col('a') }); tick(e, 500, 66); const L = col('b'); e.setState(s, { layers: L }); tick(e, 1000, 66);
  e.setState(s, { layers: { ...L, l4: { clipId: 'b4', t0: Date.now() } } }); const vu = {}; let fondu = 0, t = T.t;
  for (let i = 0; i < 200; i++) { tick(e, 33, 33); for (const l of ['l1', 'l2', 'l3', 'l4']) if (!(l in vu) && e.rt[l]?.cur?.clipId?.[0] === 'b' && e.rt[l].started) vu[l] = T.t - t; if (e.rt.l1.cur.clipId === 'b1' && e.rt.l1.t > 0 && e.rt.l1.t < 1) fondu++; }
  assert.equal(Object.keys(vu).length, 4, JSON.stringify(vu)); assert.ok(Math.max(...Object.values(vu)) - Math.min(...Object.values(vu)) < 700, JSON.stringify(vu)); assert.ok(fondu >= 8, `${fondu} images de fondu`);
});
test('sortie qui ne montre aucune vidéo de la colonne : elle attend le mur, puis suit la même colonne', () => {
  const e = moteur(true); e.skipped = l => l.id !== 'l3'; e.setState(s, { layers: col('a') }); tick(e, 500, 66); e.gate.openedElsewhere(Date.now(), 1, false, 1);
  const L = col('b'); e.setState(s, { layers: L }); tick(e, 1000, 66); assert.equal(e.rt.l3.cur.clipId, 'a3'); e.gate.openedElsewhere(Date.now(), 2, false, L.l1.t0); tick(e, 200, 66); assert.equal(e.rt.l3.cur.clipId, 'b3');
});
test('deux sorties qui ouvrent deux colonnes au même moment : la plus récente gagne partout, sans échange', () => {
  const A = moteur(true), B = moteur(true), t = Date.now(); for (const e of [A, B]) { e.setState(s, { layers: col('a', t) }); tick(e, 100, 50); } for (let i = 0; i < 90; i++) { run(50); for (const e of [A, B]) { e.gate.sharedAt = Date.now(); e.frame(); } }
  const b = Date.now(), Lb = { layers: col('b', b) }, Lc = { layers: col('c', b + 5) }; for (const e of [A, B]) e.setState(s, Lb); B.frame(); run(5); for (const e of [A, B]) e.setState(s, Lc); A.frame();
  A.gate.openedElsewhere(Date.now(), 2, false, b); B.gate.openedElsewhere(Date.now(), 2, false, b + 5);      // les deux annonces se croisent
  for (let i = 0; i < 8; i++) { run(30); for (const e of [A, B]) { e.gate.sharedAt = Date.now(); e.frame(); } }
  assert.deepEqual([A, B].map(e => e.rt.l1.cur.clipId), ['c1', 'c1']);
});
test('reprise après une pause : aucun déplacement de la vidéo, même si elle jouait un peu en retard ; position changée pendant la pause : respectée', () => {
  for (const saut of [0, 12000, -4000]) {
    const e = moteur(); let L = { l1: { clipId: 'a1', t0: Date.now() - 9000 } }; e.setState(s, { layers: L }); tick(e, 6000); const v = src(e, 'l1').v; v._t -= 0.4;      // chargement lent : 0,4 s de retard
    tick(e, 500); L = clone(L); L.l1.pausedAt = Date.now(); e.setState(s, { layers: L }); tick(e, 3000); const image = v.currentTime; v.log.length = 0;
    if (saut) { L = clone(L); L.l1.t0 -= saut; e.setState(s, { layers: L }); tick(e, 1000); }
    const n = v.log.filter(x => x[1] === 'seek').length; L = clone(L); L.l1.t0 += Date.now() - L.l1.pausedAt; delete L.l1.pausedAt; e.setState(s, { layers: L }); tick(e, 100);
    assert.equal(v.log.filter(x => x[1] === 'seek').length, n, `reprise sans déplacement (position changée de ${saut} ms)`); assert.ok(!v.paused);
    assert.ok(Math.abs(v.currentTime - image - saut / 1000) < (saut ? 0.7 : 0.2), `${image} puis ${v.currentTime}`);
  }
  // Reprise et saut de position dans le même ordre : c'est un saut, il est fait.
  const e = moteur(); let L = { l1: { clipId: 'a1', t0: Date.now() } }; e.setState(s, { layers: L }); tick(e, 5000); L = clone(L); L.l1.pausedAt = Date.now(); e.setState(s, { layers: L }); tick(e, 1000);
  e.setState(s, { layers: { l1: { clipId: 'a1', t0: Date.now() - 30000 } } }); tick(e, 500); assert.ok(Math.abs(src(e, 'l1').v.currentTime - 30.3) < 0.5);
});
test('ouverte juste avant la fin de sa boucle, plusieurs sorties : placée au début de la suivante, pas sur la dernière image', () => {
  for (const reste of [0.71, 0.9, 1.05]) {
    const e = moteur(), t0 = Date.now() - (60 - reste) * 1000 + 200; e.loadMs = 100; e.setState(s, { layers: { l1: { clipId: 'a1', t0 } } }); tick(e, 3500); const v = src(e, 'l1').v, x = v.log.filter(l => l[1] === 'seek').at(-1)[2];
    assert.ok(x < 0.01 || x < 59.5, `placée à ${x} s`); const ideal = ((Date.now() - t0) / 1000) % 60; assert.ok(Math.abs(v.currentTime - ideal) < 0.12, `${v.currentTime} pour ${ideal}`);
  }
});
/** Deux sorties en très forte surcharge, dessins décalés de quelques ms, colonnes cliquées sans arrêt : colonnes montrées par chacune, dans l'ordre.
 *  annonce = temps que met un message entre les sorties ; retard = la 2e reçoit chaque clic un peu après la 1re. */
const deuxSorties = (decalage, rythme, annonce = 3, retard = 0) => {
  const E = [moteur(true), moteur(true)], vues = [[], []], file = [], plusTard = (ms, f) => file.push([T.t + ms, f]); E[1].follows = () => true;
  E.forEach((e, i) => { e.gate.heavyGap = 1500; e.gate.onOpened = (n, solo, c) => { const o = E[1 - i].gate, t = Date.now(); plusTard(annonce, () => o.openedElsewhere(t, n, solo, c)); }; });
  let n = 0, clic = T.t;
  const passe = ms => { for (const fin = T.t + ms; T.t < fin;) { run(decalage); un(0); run(66 - decalage); un(1); } }, un = i => { while (file.length && file[0][0] <= T.t) file.shift()[1](); if (n < 40 && T.t >= clic) { n++; clic += rythme; const L = col('ab'[n % 2]); E[0].setState(s, { layers: L }); plusTard(retard, () => E[1].setState(s, { layers: L })); } const e = E[i]; e.gate.sharedAt = Date.now(); e.frame(); const c = e.rt.l1?.cur?.t0; if (c && vues[i].at(-1) !== c) vues[i].push(c); };
  passe(40 * rythme + 6000); return vues;
};
test('très forte surcharge, clics sans arrêt : les deux sorties montrent exactement les mêmes colonnes', () => {
  for (const [annonce, retard] of [[3, 0], [15, 4], [40, 30]]) for (const d of [1, 5, 20, 33, 47, 61]) for (const r of [170, 250, 310]) { const [a, b] = deuxSorties(d, r, annonce, retard); assert.ok(a.length >= 5, `${a.length} colonnes`); assert.deepEqual(b, a, `décalage ${d}, clics toutes les ${r} ms, annonce ${annonce} ms, retard ${retard} ms`); }
});
test('calque remontré pendant que le dessin est allégé : la vidéo part après 1,2 s, sinon 0,7 s', () => {
  for (const [slow, min, max] of [[false, 650, 850], [true, 1150, 1350]]) {
    const e = moteur(); e.loadMs = 200; e.cadence = { slow }; e.setState(s, { layers: { l1: { clipId: 'a1', t0: Date.now() - 20000 } } }); e.frame(); const v = src(e, 'l1').v; let saut = 0, depart = 0;
    for (let i = 0; i < 400 && !depart; i++) { tick(e, 10, 10); saut ||= v.log.find(x => x[1] === 'seek')?.[0] || 0; if (saut) depart = v.log.find(x => x[1] === 'play' && x[0] > saut)?.[0] || 0; }
    const d = depart - saut; assert.ok(d >= min && d <= max, `départ ${d} ms après la mise en place (allégé : ${slow})`);
  }
});
test('dessin allégé, ouverte 0,5 à 0,9 s avant la fin de sa boucle : placée au début de la suivante, et à l’heure', () => {
  for (const reste of [0.5, 0.7, 0.9]) {
    const e = moteur(), t0 = Date.now() - (60 - reste) * 1000 + 1200; e.loadMs = 200; e.cadence = { slow: true }; e.setState(s, { layers: { l1: { clipId: 'a1', t0 } } }); tick(e, 3500); const v = src(e, 'l1').v, x = v.log.filter(l => l[1] === 'seek').at(-1)[2];
    assert.ok(x < 0.01 || x < 59, `placée à ${x} s`); const ideal = ((Date.now() - t0) / 1000) % 60; assert.ok(Math.abs(v.currentTime - ideal) < 0.12, `${v.currentTime} pour ${ideal}`);
  }
});
test('la principale cale entre la mise en place et le départ : l’autre sortie part avec elle, pas en avance', () => {
  for (const [retard, attendu] of [[0, 0], [0.8, 0.8], [5, 2]]) {
    const e = moteur(), t0 = Date.now() - 20000; e.loadMs = 200; let r = 0; e.lagHere = () => r; e.setState(s, { layers: { l1: { clipId: 'a1', t0 } } }); tick(e, 600); r = retard; tick(e, 5000);
    const v = src(e, 'l1').v, ecart = (Date.now() - t0) / 1000 - v.currentTime; assert.ok(Math.abs(ecart - attendu) < 0.12, `retard ${ecart} pour ${attendu}`); assert.equal(v.log.filter(x => x[1] === 'seek').length, 1, 'un seul déplacement');
  }
});
test('très forte surcharge : une sortie bloquée plus d’une seconde prend tout de suite la colonne déjà choisie par la principale', () => {
  for (const bloc of [900, 1100, 1500, 3000]) {
    const e = moteur(true); e.follows = () => true; e.setState(s, { layers: col('a') }); tick(e, 6000, 66); const t0 = Date.now(), t = T.t;
    e.setState(s, { layers: col('b', t0) }); e.gate.openedElsewhere(t0, 1, false, t0); run(bloc); while (e.rt.l1.cur.clipId !== 'b1' && T.t - t < 9000) tick(e, 33, 33);
    assert.ok(T.t - t < bloc + 200, `colonne prise après ${T.t - t} ms pour un blocage de ${bloc} ms`);
  }
  // Un nouveau clic pendant le blocage : la colonne de la principale d'abord, la nouvelle à son tour.
  const e = moteur(true); e.follows = () => true; e.setState(s, { layers: col('a') }); tick(e, 6000, 66); const t0 = Date.now(), t = T.t;
  e.setState(s, { layers: col('b', t0) }); e.gate.openedElsewhere(t0, 1, false, t0); run(1100); e.setState(s, { layers: col('c') }); run(100); tick(e, 200, 33); assert.equal(e.rt.l1.cur.clipId, 'b1', 'même colonne que la principale'); tick(e, 6000, 33); assert.equal(e.rt.l1.cur.clipId, 'c1', 'puis la dernière demandée'); assert.ok(T.t > t);
});
test('vidéo ralentie ou accélérée ouverte près de la fin de sa boucle, dessin allégé : image fixe 2,5 s au plus', () => {
  for (const speed of [0.25, 0.5, 1, 2]) for (const reste of [0.3, 0.6, 0.95]) {
    const { s: S, add: A } = show(0, ['l1']); A('x1', { speed }); const e = moteur(), t0 = Date.now() - (60 - reste) / speed * 1000 + 1200; e.loadMs = 200; e.cadence = { slow: true }; e.setState(S, { layers: { l1: { clipId: 'x1', t0 } } });
    const t = T.t; e.frame(); const v = src(e, 'l1').v; while (!v.on && T.t - t < 9000) tick(e, 16); assert.ok(T.t - t < 2700, `vitesse ${speed}, reste ${reste} : partie après ${T.t - t} ms`);
  }
});
const pese = (e, ms, poids, f) => { for (let i = 0; i < ms; i += 16) { run(16); e.gate.weigh(Date.now(), typeof poids === 'function' ? poids() : poids); e.frame(); f?.(); } };
test('mémoire de la carte pleine : colonnes en rafale espacées, entières, la dernière arrive ; à rythme normal, aucune attente', () => {
  for (const rythme of [120, 300, 500, 800]) {
    const e = moteur(); e.setState(s, { layers: col('a') }); pese(e, 6000, 19);
    let prises = 0, avant = 'a1', max = 0, der; const suit = ms => pese(e, ms, 19, () => { const c = e.rt.l1.cur.clipId; max = Math.max(max, [...e.sources.values()].filter(x => x.src.v && x.src.opened).length); if (c !== avant) { avant = c; prises++; assert.equal(e.rt.l2.cur.clipId[0], c[0], 'colonne entière'); } });
    for (let k = 0; k < Math.round(10000 / rythme); k++) { der = 'bca'[k % 3]; e.setState(s, { layers: col(der) }); suit(rythme); }
    suit(4000); assert.equal(e.rt.l1.cur.clipId, der + '1', `${rythme} ms : dernière colonne`); assert.ok(prises >= 4 && prises <= 7, `${rythme} ms : ${prises} colonnes montrées`); assert.ok(max <= 4, `${rythme} ms : ${max} vidéos ouvertes à la fois`);
    pese(e, 3000, 19); const t = T.t; e.setState(s, { layers: col(der === 'a' ? 'b' : 'a') }); while (e.rt.l1.cur.clipId === der + '1' && T.t - t < 5000) pese(e, 16, 19); assert.ok(T.t - t < 60, `rythme normal : prise après ${T.t - t} ms`);
  }
});
test('mémoire de la carte pleine : au changement de scène, l’ancienne reste jusqu’à la nouvelle, jamais plus de vide que le temps d’ouverture', () => {
  const x = clone(s); x.scenes = [{ id: 'S2', name: 'S2', layers: ['m1', 'm2'].map(id => ({ ...s.layers[0], id, name: id })) }];
  for (const lourd of [false, true]) for (const d of [100, 300, 1000, 2000]) { const e = moteur(lourd); e.setState(x, { layers: col('a') }); pese(e, 6000, 24); e.setState(x, { layers: col('b') }); pese(e, d, 24); const t0 = Date.now(); let vide = 0;
    e.setState(x, { sceneId: 'S2', layers: { m1: { clipId: 'c1', t0 }, m2: { clipId: 'c2', t0 } } }); if (lourd) e.gate.sharedAt = Date.now(); pese(e, 5000, 24, () => { if (![...e.sources.values()].some(y => y.src.ready)) vide += 16; });
    assert.ok(vide <= 450, `${lourd ? 'surcharge' : 'mémoire'}, ${d} ms après la colonne : vide ${vide} ms`); assert.equal(e.rt.m1?.cur?.clipId, 'c1'); assert.ok(src(e, 'm1').ready); }
});
test('image lancée juste après une colonne, carte pleine entre-temps : la vidéo d’avant ne revient pas', () => {
  for (const d of [200, 400, 800]) { let p = 3; const e = moteur(), suite = [], q = () => p; e.setState(s, { layers: col('a') }); pese(e, 6000, q); const L = col('b'); e.setState(s, { layers: L }); pese(e, 150, q); p = 24; pese(e, d - 150, q);
    e.setState(s, { layers: { ...L, l1: { clipId: 'c3', t0: Date.now() } } }); pese(e, 3000, q, () => { const c = e.rt.l1.cur.clipId; if (suite.at(-1) !== c) suite.push(c); }); assert.deepEqual(suite, ['c3'], `${d} ms`); }
});
test('une vidéo seule lancée après une colonne de douze : tout de suite, depuis son début', () => {
  const e = moteur(); e.setState(s, { layers: col('a') }); pese(e, 6000, 12); const L = col('b'); e.setState(s, { layers: L }); pese(e, 500, 12); const t = T.t; let vu = 0; e.setState(s, { layers: { ...L, l4: { clipId: 'b4', t0: Date.now() } } });
  pese(e, 3000, 12, () => { if (!vu && src(e, 'l4')?.ready) vu = T.t - t; }); assert.ok(vu > 0 && vu < 700, `${vu} ms`);
});
const scenes = () => { const x = clone(s); x.scenes = ['S2', 'S3'].map(S => ({ id: S, name: S, layers: ['m1', 'm2'].map(i => ({ ...s.layers[0], id: S + i, name: S + i })) })); return x; };
const scene = (S, c, t0 = Date.now()) => ({ sceneId: S, layers: { [S + 'm1']: { clipId: c + '1', t0 }, [S + 'm2']: { clipId: c + '2', t0 } } });
const plein = e => Object.values(e.rt).some(rt => [rt.cur, rt.prev].some(x => x && e.sources.get(x.sid)?.src.ready));
test('scènes enchaînées sur une carte pleine ou très chargée : le mur n’est jamais vide, la mémoire tenue, la dernière arrive', () => {
  const x = scenes();
  for (const lourd of [false, true]) for (const d of [150, 300, 600, 1000, 1500, 3000]) {
    const e = moteur(lourd); if (lourd) Object.defineProperty(e.gate, 'heavy', { get: () => true, set() {} });
    const va = (ms, f) => { for (let i = 0; i < ms; i += 16) { if (lourd) { run(16); e.gate.sharedAt = Date.now(); e.frame(); f(); } else pese(e, 16, 19, f); } };
    let vide = 0, max = 0, der, S; e.setState(x, { layers: col('a') }); va(6000, () => {}); const f = () => { if (!plein(e)) vide += 16; max = Math.max(max, [...e.sources.values()].filter(y => y.src.v && y.src.opened).length); };
    for (let k = 0; k < Math.round(9000 / d); k++) { der = 'bca'[k % 3]; S = k % 2 ? 'S2' : 'S3'; e.setState(x, scene(S, der)); va(d, f); } va(5000, f);
    const nom = `${lourd ? 'surcharge' : 'mémoire'}, ${d} ms`; assert.equal(e.rt[S + 'm1']?.cur?.clipId, der + '1', nom + ' : dernière scène'); assert.equal(e.held, null, nom); assert.ok(max <= 4, `${nom} : ${max} vidéos ouvertes`);
    const prises = Math.ceil(14000 / (lourd ? 4000 : 2500)) + 1; assert.ok(vide <= prises * 450, `${nom} : vide ${vide} ms`);
  }
});
test('scène en attente vidée ou annulée : effet immédiat', () => {
  const x = scenes(), e = moteur(); e.setState(x, { layers: col('a') }); pese(e, 6000, 19); e.setState(x, { layers: col('b') }); pese(e, 500, 19); e.setState(x, scene('S2', 'c')); pese(e, 200, 19); assert.equal(e.rt.l1?.cur?.clipId, 'b1'); assert.ok(e.held != null);
  e.setState(x, { sceneId: 'S2', layers: {} }); pese(e, 50, 19); assert.equal(plein(e), false, 'tout éteint tout de suite');
});
test('la même vidéo dans plusieurs zones ne prend qu’une place', () => {
  const e = moteur(), c = { type: 'video', src: '/media/z.mp4' }, d = { type: 'video', src: '/media/k.mp4' }; assert.equal(e.colonne([c, { ...c }, { ...c }]), 1); e.tailles = new Map([['/media/k.mp4', 4]]); assert.equal(e.colonne([c, d]), 5); e.murs = n => Math.min(n, 2); assert.equal(e.colonne([c, d]), 7);
});
test('ordre manqué par une sortie bloquée : scène et colonne se rejoignent, jamais deux contenus toute l’attente', () => {
  const x = scenes(), base = c => ({ sceneId: '', layers: col(c) });
  for (const [nom, un, deux] of [['même scène', () => scene('S2', 'b'), () => scene('S2', 'c')], ['colonne puis scène', () => base('b'), () => scene('S2', 'c')], ['scène puis retour', () => scene('S2', 'b'), () => base('c')], ['deux scènes', () => scene('S2', 'b'), () => scene('S3', 'c')]]) for (const bloc of [64, 304, 896]) {
    const A = moteur(), B = moteur(); B.follows = () => true; for (const [e, o] of [[A, B], [B, A]]) { e.murs = n => Math.min(n, 9); e.jouent = () => true; e.onVideoOpened = (n, t, c) => o.gate.openedElsewhere(Date.now(), n, !!t, Number.isFinite(c) ? c : null); }
    const va = (ms, b = true) => { for (let i = 0; i < ms; i += 16) { run(16); for (const e of [A, B]) e.gate.weigh(Date.now(), 19); A.frame(); if (b) B.frame(); const c = e => Object.values(e.rt).map(r => r.cur?.clipId || '-').sort().join(); if (b && c(A) !== c(B)) ecart += 16; } };
    let ecart = 0; for (const e of [A, B]) e.setState(x, base('a')); va(6000); ecart = 0;
    const p = un(); for (const e of [A, B]) e.setState(x, p); va(32, false); const q = deux(); for (const e of [A, B]) e.setState(x, q); va(bloc - 32, false); va(7000);
    assert.ok(ecart <= 160, `${nom}, blocage ${bloc} ms : ${ecart} ms de contenus différents`); assert.ok(Object.values(B.rt).some(r => r.cur?.clipId === 'c1'), nom + ' : dernière demande');
  }
});
test('scène en attente : sortie zone vide, noir et pause', () => {
  const x = scenes(), pret = (o = {}) => { const e = moteur(); Object.assign(e, o); e.setState(x, { layers: col('a') }); pese(e, 6000, 19); e.setState(x, { layers: col('b') }); pese(e, 700, 19); return e; };
  let e = moteur(); e.jouent = () => true; e.setState(x, { layers: {} }); pese(e, 3000, 19); e.gate.openedElsewhere(Date.now(), 2, false, Date.now()); pese(e, 300, 19); e.setState(x, scene('S2', 'c')); pese(e, 600, 19); assert.ok(e.held != null, 'une sortie vide attend avec les autres');
  e = pret(); e.setState(x, { ...scene('S2', 'c'), blackout: true }); pese(e, 1000, 19); assert.equal(e.rt.l1, undefined, 'noir : l’ancienne scène est fermée'); e.setState(x, { ...e.live, blackout: false }); let vieux = false; pese(e, 4000, 19, () => { vieux ||= !!e.rt.l1; }); assert.equal(vieux, false); assert.equal(e.rt.S2m1.cur.clipId, 'c1');
  e = pret(); const q = scene('S2', 'c'); e.setState(x, q); pese(e, 100, 19); for (const L of Object.values(q.layers)) L.pausedAt = Date.now(); e.setState(x, q); pese(e, 100, 19); const v = src(e, 'l1').v, t = v.currentTime; pese(e, 600, 19); assert.ok(Math.abs(v.currentTime - t) < 0.15, 'pause : le mur se fige'); pese(e, 4000, 19); assert.equal(e.rt.S2m1.cur.clipId, 'c1');
});
test('noir d’une seule sortie levé pendant l’attente : la nouvelle scène s’ouvre tout de suite', () => {
  const x = scenes(), e = moteur(); e.jouent = () => true; e.setState(x, { layers: col('a') }); pese(e, 6000, 19); e.setState(x, { layers: col('b') }); pese(e, 300, 19); const q = scene('S2', 'c'); e.setState(x, { ...q, blackout: true }); pese(e, 900, 19); assert.equal(e.eteinte, true);
  let vide = 0; e.setState(x, { ...q, blackout: false }); pese(e, 3000, 19, () => { if (!plein(e)) vide += 16; }); assert.ok(vide <= 450, `${vide} ms`); assert.equal(e.rt.S2m1.cur.clipId, 'c1');
});
test('colonne retenue en mémoire : un calque arrêté ensuite n’y revient pas', () => {
  const e = moteur(), L = col('a'), t = L.l1.t0; e.setState(s, { layers: L }); e.setState(s, { layers: { l1: L.l1, l2: { clipId: null, t0: t } } }); assert.equal(e.colSeen.get(t).tout.l2.clipId, null);
});
test('image, effet ou vidéo remplacés : plus comptés dès la fin du fondu, même gardés encore ouverts', () => {
  const { s: x, add } = show(['a', 'b'], ['l1']); add('im', { type: 'image' }); add('v', {}); add('w', {}); const e = moteur(), dit = () => [...e.sources].filter(([id]) => e.demanded(id)).map(([, y]) => y.src.clip.id).join();
  for (const [un, deux] of [['im', 'v'], ['v', 'w'], ['w', 'im']]) {
    e.setState(x, { layers: { l1: { clipId: un, t0: Date.now() } } }); pese(e, 3000, 1); assert.equal(dit(), un); e.setState(x, { layers: { l1: { clipId: deux, t0: Date.now() } } });
    let garde = false; pese(e, 3000, 1, () => { if (e.rt.l1.cur?.clipId === deux) { assert.equal(dit(), deux); garde ||= e.sources.size > 1 && !e.rt.l1.prev; } }); assert.ok(garde, 'l’ancienne reste bien ouverte un moment');
  }
});
test('écran retour : un clip « retour » recouvert par un autre ne compte plus, celui qui est dessiné compte', () => {
  const { s: x, add } = show(['a'], ['l1', 'l2']); add('af', { type: 'image', retour: true }); add('v', { retour: true }); const e = moteur(); e.only = { retour: true }; const o = {};
  const va = (ms) => { for (let i = 0; i < ms; i += 16) { run(16); e.frame(); e.presentRetour(100, 100, o); } }, dit = () => [...e.sources].filter(([id]) => e.demanded(id)).map(([, y]) => y.src.clip.id).join();
  const L = { l1: { clipId: 'af', t0: Date.now() } }; e.setState(x, { layers: L }); va(1000); assert.equal(dit(), 'af'); e.setState(x, { layers: { ...L, l2: { clipId: 'v', t0: Date.now() } } }); va(1200); assert.equal(dit(), 'v');
});
