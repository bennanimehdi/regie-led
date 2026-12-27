/* Santé : ce qu'elle annonce pour des situations connues, et sur un vrai journal rejoué (chiffres seulement). */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { newHealth, outHealth, machineHealth, lowBattery, dropLevel, realDrops } from '../js/health.js';
import { newMargin, marginStep } from '../js/margin.js';
import { ecoStep, ECO_PX } from '../js/mirror.js';

const vid = (o = {}) => ({ name: 'Boucle', w: 1920, h: 1080, fps: 30, drop: 0, rate: 1, ahead: 8, ...o });
const h = (o = {}) => ({ late: 0, dropped: 0, lost: 0, videos: 1, vids: [vid()], heavy: [], ...o });
const run = (m, n = 5, st = newHealth()) => { let r; for (let i = 0; i < 5; i++) outHealth(st, { fps: 60, h: h(), hz: 60 }); for (let i = 0; i < n; i++) r = outHealth(st, { fps: 60, hz: 60, h: h(), ...m }); return r; };

test('tout va bien : 60 Hz, 120 Hz qui descend à 80 images/s, vidéo 4K fluide', () => {
  assert.equal(run({}).lvl, 'ok');
  assert.equal(run({ hz: 120, fps: 80 }).lvl, 'ok');
  assert.deepEqual(run({ h: h({ heavy: ['Fond (3840×2160)'] }) }).why, []);
});
test('dessin allégé exprès (puce Intel) : 30 images/s à 60 Hz et 25 à 50 Hz sont normales, un vrai ralentissement alerte encore', () => {
  const r = run({ fps: 30, h: h({ allege: true }) }); assert.equal(r.lvl, 'ok'); assert.equal(r.ref, 30); assert.match(r.info, /puce Intel/);
  assert.equal(run({ fps: 25, hz: 50, h: h({ allege: true }) }).lvl, 'ok');
  assert.equal(run({ fps: 15, h: h({ allege: true }) }).lvl, 'bad');
  assert.equal(run({ fps: 30 }).lvl, 'bad');                                  // sans allègement voulu : toujours une alerte
});
test('dessin allégé, fréquence d’écran inconnue (navigateur) : 25 et 30 images/s sans alerte', () => {
  for (const fps of [25, 30]) assert.equal(run({ fps, hz: 0, h: h({ allege: true }) }).lvl, 'ok');
});
test('ouvrir une 2e sortie déjà allégée ne fait pas tomber la marge', () => {
  const a = newHealth(), b = newHealth(), st = newMargin(), m = { cpu: 15, sysCpu: 20, mem: 900, cores: 8, hwDecode: true, thermal: 'nominal' }; let alerts = 0, r;
  const one = s => { const x = h({ allege: true }); return { name: 'S', fps: 30, late: 0, dropped: 0, gpuMs: 2, workMs: 1, vids: x.vids, ref: outHealth(s, { fps: 30, h: x, hz: 60 }).ref }; };
  for (let i = 0; i < 40; i++) { r = marginStep(st, { outs: i < 20 ? [one(a)] : [one(a), one(b)], machine: m }, 1e6 + i * 1000); if (i > 10) assert.equal(r.level, 'ok', 'seconde ' + i); if (r.alert) alerts++; }
  assert.equal(alerts, 0);
});
test('ouverture de la sortie : jamais d’alerte', () => {
  const st = newHealth();
  for (let i = 0; i < 5; i++) assert.equal(outHealth(st, { fps: i * 10, h: h({ late: 6 }), hz: 60 }).lvl, 'ok');
  assert.equal(outHealth(st, { fps: 60, h: h(), hz: 60 }).lvl, 'ok');
});
test('vidéo accélérée : expliqué, sans alerte ; la même perte à vitesse normale alerte', () => {
  const r = run({ h: h({ dropped: 14, lost: 0, vids: [vid({ rate: 2, drop: 14 })] }) });
  assert.equal(r.lvl, 'ok'); assert.match(r.info, /« Boucle » \(2×\)/);
  assert.equal(run({ h: h({ dropped: 14, lost: 14, vids: [vid({ drop: 14 })] }) }).lvl, 'bad');
});
test('pertes jugées selon le nombre de vidéos', () => {
  const six = [1, 2, 3, 4, 5, 6].map(() => vid({ fps: 60 }));
  assert.equal(dropLevel(h({ lost: 6, vids: six })), 'ok');
  assert.equal(dropLevel(h({ lost: 60, vids: six })), 'bad');
  assert.equal(dropLevel(h({ lost: 2 })), 'warn');
  assert.equal(realDrops({ dropped: 5 }), 5);                                   // ancienne fenêtre de sortie
});
test('un seul écran qui saccade parmi dix ; vidéo accélérée qui ne montre presque plus rien : signalés', () => {
  const nine = Array.from({ length: 9 }, () => vid({ fps: 60 }));
  assert.equal(dropLevel(h({ lost: 15, vids: [...nine, vid({ drop: 15, bad: true })] })), 'bad');
  assert.equal(run({ h: h({ lost: 20, vids: [vid({ rate: 1.5, drop: 20, bad: true })] }) }).lvl, 'bad');
});
test('une seule mauvaise seconde = à surveiller ; deux = risque de coupure ; retour au calme = fluide', () => {
  const st = newHealth(); run({}, 5, st);
  const bad = { fps: 20, h: h({ late: 9 }), hz: 60 };
  assert.equal(outHealth(st, bad).lvl, 'warn'); assert.equal(outHealth(st, bad).lvl, 'bad');
  assert.equal(outHealth(st, { fps: 60, h: h(), hz: 60 }).lvl, 'ok');
});
test('vraies pannes : sortie lente, écran à 30 Hz, fenêtre cachée, décodage processeur', () => {
  assert.equal(run({ fps: 30 }).lvl, 'bad'); assert.equal(run({ fps: 48 }).lvl, 'warn');
  const r = run({ fps: 30, hz: 30 }); assert.equal(r.lvl, 'warn'); assert.match(r.why.join(), /30 Hz/);
  assert.match(run({ h: h({ hidden: true }) }).why[0], /cachée/);
  assert.match(run({ hwDecode: false, hwDecodeBest: true, h: h({ lost: 12 }) }).why.join(), /carte graphique/);
  assert.doesNotMatch(run({ hwDecode: false, hwDecodeBest: false, h: h({ lost: 12 }) }).why.join(), /carte graphique/);      // NVIDIA : ce menu fige les vidéos
  assert.doesNotMatch(run({ fps: 30, h: h({ videos: 0, vids: [] }) }).why.join(), /Windows|logiciel/);
});
test('vidéo bloquée : signalée, même si la sortie tourne à 60 images/s', () => {
  const r = run({ h: h({ stuck: ['Logo'] }) }); assert.equal(r.lvl, 'bad'); assert.match(r.why[0], /bloquée.*« Logo »/);
  assert.equal(run({ h: h({ stuck: ['Logo'] }) }, 1).lvl, 'warn');
});
test('batterie : voyant vert sans chargeur, jaune seulement sous 20 %', () => {
  const m = { mem: 700, memTotal: 36864, thermal: 'nominal', onBattery: true };
  for (const battery of [100, 50, 20, undefined]) assert.deepEqual(machineHealth({ ...m, battery }), { lvl: 'ok', why: [] });
  const r = machineHealth({ ...m, battery: 19 }); assert.equal(r.lvl, 'warn'); assert.match(r.why[0], /batterie faible \(19 %\).*chargeur/);
  assert.equal(machineHealth({ ...m, battery: 4, onBattery: false }).lvl, 'ok'); assert.equal(lowBattery(null), false);      // en charge : rien
});
test('mémoire selon l’ordinateur', () => {
  const m = { mem: 8600, thermal: 'nominal', onBattery: false };
  assert.equal(machineHealth({ ...m, memTotal: 36864 }).lvl, 'ok');
  assert.equal(machineHealth({ ...m, memTotal: 16384 }).lvl, 'warn');
  assert.equal(machineHealth({ ...m, memTotal: 8192 }).lvl, 'bad');
  assert.equal(machineHealth(null).lvl, 'ok');
});
test('aperçu miroir : seulement sortie ouverte et scène lourde, et il reste une minute', () => {
  const st = { since: 0 };
  assert.equal(ecoStep(st, { open: true, px: 2e6 }, 1000), false);
  assert.equal(ecoStep(st, { open: true, px: ECO_PX }, 2000), true);
  assert.equal(ecoStep(st, { open: true, px: 0 }, 50000), true);
  assert.equal(ecoStep(st, { open: true, px: 0 }, 63000), false);
  assert.equal(ecoStep(st, { open: false, px: 9e9 }, 65000), false);
  assert.equal(ecoStep(st, { open: true, px: 0, weak: true }, 66000), true); assert.equal(ecoStep(st, { open: false, px: 0, weak: true }, 67000), false);
});
test('vrai journal rejoué (9 min, vidéos à 2×, deux à-coups) : jamais « risque de coupure », jamais marge épuisée', () => {
  const rows = JSON.parse(readFileSync(new URL('./journal-mac.json', import.meta.url))), st = newHealth(), mg = newMargin();
  let warns = 0, n = 0, low = 0, s = st;
  for (const r of rows) {
    if (!r) { s = newHealth(); marginStep(mg, { outs: [], machine: {} }); continue; }
    const [t, fps, late, drop, maxMs, videos, gpuMs, workMs, v, rate, cpu, sysCpu, mem, hz] = r;
    const x = h({ late, dropped: drop, lost: rate === 1 ? drop : 0, maxMs, videos, vids: v.map(([w, hh, f]) => vid({ w, h: hh, fps: f, rate })) });
    const o = outHealth(s, { fps, h: x, hz }); n++;
    assert.notEqual(o.lvl, 'bad', 'à ' + t); if (o.lvl === 'warn') warns++;
    const m = marginStep(mg, { outs: [{ name: 'LED', fps, ref: o.ref, late, dropped: dropLevel(x) === 'ok' ? 0 : realDrops(x), gpuMs, workMs, vids: x.vids }], machine: { cpu, sysCpu, mem, memTotal: 36864, cores: 14, hwDecode: true, thermal: 'nominal', onBattery: true } }, t * 1000);
    if (m?.level && m.level !== 'ok') low++;
  }
  assert.ok(n > 400); assert.ok(warns <= 6, warns + ' secondes « à surveiller »'); assert.equal(low, 0);
});

test('puce graphique saturée : dit en clair, jamais présenté comme un rythme normal', () => {
  const st = newHealth(); let r; for (let i = 0; i < 12; i++) r = outHealth(st, { fps: 30, hz: 60, h: { allege: true, sature: true, videos: 6 } });
  assert.equal(r.lvl, 'warn'); assert.match(r.why.join(), /trop de vidéos/); assert.ok(!/exprès/.test(r.info || ''));
});
test('sorties à 15 images/s exprès : dit clairement, sans crier au risque de coupure ni aux saccades', () => {
  const st = newHealth(); let r; for (let i = 0; i < 12; i++) r = outHealth(st, { fps: 15, hz: 60, h: { allege: true, profond: true, sature: true, videos: 6 } });
  assert.equal(r.lvl, 'warn'); assert.equal(r.ref, 15); assert.match(r.why.join(), /15 images\/s/);
});
test('écran retour calme à 15 images/s : voyant vert, une information et pas « trop de vidéos »', () => {
  const st = newHealth(); let r; for (let i = 0; i < 8; i++) r = outHealth(st, { fps: 15, hz: 60, h: { allege: true, profond: true, sature: true, calme: true, videos: 0, vids: [], late: 0, dropped: 0, lost: 0 } });
  assert.equal(r.lvl, 'ok'); assert.deepEqual(r.why, []); assert.match(r.info, /écran retour sans vidéo/);
});
