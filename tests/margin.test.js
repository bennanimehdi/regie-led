/* Marge avant saccades : ce que la jauge annonce pour des situations connues. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newMargin, marginStep } from '../js/margin.js';

const vid = (o = {}) => ({ id: 'v', name: 'Boucle', w: 1920, h: 1080, fps: 30, ahead: 8, ...o });
const out = (o = {}) => ({ name: 'LED', fps: 60, ref: 60, late: 0, dropped: 0, gpuMs: 2, workMs: 1, vids: [vid()], ...o });
const pc = (o = {}) => ({ cpu: 15, sysCpu: 20, mem: 900, cores: 8, hwDecode: true, thermal: 'nominal', onBattery: false, ...o });
/** n secondes identiques ; rend la dernière mesure et le nombre d'alertes. */
const run = (outs, machine, n = 18, st = newMargin(), t = 1e6) => {
  let r, alerts = 0;
  for (let i = 0; i < n; i++) { r = marginStep(st, { outs, machine }, t + i * 1000); if (r?.alert) alerts++; }
  return { ...r, alerts, st };
};

test('marge bonne : rien à signaler', () => {
  const r = run([out()], pc());
  assert.equal(r.level, 'ok'); assert.equal(r.label, 'bonne'); assert.equal(r.cause, ''); assert.equal(r.alerts, 0);
});
test('sortie fermée ou cachée : pas de marge', () => {
  assert.equal(marginStep(newMargin(), { outs: [], machine: pc() }), null);
  assert.equal(marginStep(newMargin(), { outs: [out({ hidden: true })], machine: pc() }), null);
});
test('prévient AVANT les saccades : 60 i/s, aucune image perdue, mais carte graphique presque à fond', () => {
  const r = run([out({ gpuMs: 15.5 })], pc());
  assert.equal(r.level, 'warn'); assert.match(r.cause, /carte graphique/); assert.equal(r.alerts, 1);
});
const k4 = n => Array.from({ length: n }, (_, i) => vid({ id: 'k' + i, name: 'Fond 4K', w: 3840, h: 2160, fps: 60 }));
test('plusieurs 4K fluides : cause nommée, sans alerte ; la capacité prouvée remonte la marge', () => {
  const st = newMargin(), a = run([out({ vids: k4(6) })], pc(), 10, st);
  assert.equal(a.level, 'ok'); assert.equal(a.alerts, 0); assert.match(a.cause, /6 vidéos.*Fond 4K.*3840×2160/); assert.match(a.advice, /allège « Fond 4K »/);
  const b = run([out({ vids: k4(6) })], pc(), 20, st); assert.ok(b.pct > a.pct); assert.equal(b.level, 'ok');
});
test('trop de 4K : images perdues, alerte avec la vraie cause, et la limite est retenue', () => {
  const st = newMargin(), r = run([out({ dropped: 60, vids: k4(10).map(v => ({ ...v, fps: 25 })) })], pc(), 20, st);
  assert.equal(r.level, 'bad'); assert.equal(r.alerts, 1); assert.match(r.cause, /10 vidéos.*images sont perdues/); assert.ok(st.limit > 1e9);
  const ok = run([out()], pc(), 20, st, 2e6); assert.equal(ok.level, 'ok');
  assert.equal(run([out({ vids: k4(5).map(v => ({ ...v, fps: 47 })) })], pc(), 20, st, 3e6).level, 'warn');      // tout près de la limite : prévient avant
});
test('décodage par le processeur : moins de capacité, menu conseillé seulement sur puce Intel seule', () => {
  const go = hwDecodeBest => run([out({ vids: [1, 2, 3, 4, 5].map(i => vid({ id: 'v' + i })) })], pc({ hwDecode: false, hwDecodeBest, cores: 8 })), r = go(true);
  assert.equal(r.level, 'warn'); assert.match(r.advice, /Décoder les vidéos avec la carte graphique/);
  const n = go(false); assert.equal(n.level, 'warn'); assert.doesNotMatch(n.advice, /carte graphique/);      // NVIDIA (Lenovo, 24/12) : ce menu y fige les vidéos
});
test('autres logiciels, batterie, chaleur, disque', () => {
  assert.match(run([out()], pc({ sysCpu: 94 })).cause, /autres logiciels/);
  assert.doesNotMatch(run([out()], pc({ cpu: 65, sysCpu: 100 })).cause, /autres logiciels/);      // HP, 18/12 : la régie prenait 65 %, les autres 35 %
  assert.equal(run([out()], pc({ onBattery: true, battery: 60 })).note, ''); const b = run([out()], pc({ onBattery: true, battery: 15 })); assert.equal(b.label, 'bonne'); assert.match(b.note, /chargeur/);      // rappelé, sans alarmer
  assert.match(run([out()], pc({ thermal: 'serious' })).cause, /chaud/);
  assert.match(run([out({ vids: [vid({ ahead: 0.1 })] })], pc()).cause, /« Boucle ».*OneDrive/);
});
test('une seconde de saccades au lancement d’un clip ne déclenche rien ; des saccades qui durent, si', () => {
  const st = newMargin(); run([out()], pc(), 16, st);
  const one = marginStep(st, { outs: [out({ late: 8, fps: 40 })], machine: pc() }, 2e6);
  assert.equal(one.level, 'ok');
  const r = run([out({ late: 5 })], pc(), 10, st, 3e6);
  assert.equal(r.level, 'bad'); assert.match(r.cause, /cause inconnue/); assert.equal(r.alerts, 1);
});
test('chute de 1 à 4 s : aucun message, et la jauge revient au vert 3 s après (Lenovo, 24/12)', () => {
  for (const n of [1, 2, 3, 4]) {
    const st = newMargin(); run([out()], pc(), 16, st);
    assert.equal(run([out({ late: 8, fps: 40, dropped: 9 })], pc(), n, st, 2e6).alerts, 0, n + ' s');
    const after = run([out()], pc(), 3, st, 3e6); assert.equal(after.alerts, 0); assert.equal(after.level, 'ok'); assert.equal(after.cause, '');
  }
});
test('ralentissement qui dure puis s’arrête : un message pendant, aucun après', () => {
  const st = newMargin(); run([out()], pc(), 16, st);
  assert.equal(run([out({ late: 8, fps: 40 })], pc(), 9, st, 2e6).alerts, 1);
  const after = run([out()], pc(), 4, st, 3e6); assert.equal(after.alerts, 0); assert.equal(after.level, 'ok');
});
test('ouverture de la sortie hachée, ou écran 120 Hz à 90 i/s : pas d’alerte', () => {
  const st = newMargin(); run([out({ fps: 20, late: 9 })], pc(), 5, st);
  assert.equal(run([out()], pc(), 12, st).alerts, 0);
  assert.equal(run([out({ ref: 120, fps: 90 })], pc()).label, 'bonne');
});
test('au plus un message toutes les 2 minutes', () => {
  assert.equal(run([out({ gpuMs: 15.5 })], pc(), 100).alerts, 1);
});
test('limite de décodage : jamais sous ce qui a déjà été lu sans perte, ni à cause d’un disque lent', () => {
  const st = newMargin(); run([out({ vids: k4(6) })], pc(), 20, st); run([out({ dropped: 30, vids: k4(4) })], pc(), 20, st, 2e6); assert.equal(st.limit, 0);
  const d = newMargin(); run([out({ dropped: 30, vids: k4(4).map(v => ({ ...v, ahead: 0.1 })) })], pc(), 20, d); assert.equal(d.limit, 0);
});
// 18/12, M3 Max + télé HAIER : 4 vidéos HD, régie à 6 %, et la jauge disait 70 % « bonne », sans dire pourquoi.
const hd4 = [vid(), vid({ id: 'b' }), vid({ id: 'c' }), vid({ id: 'd', fps: 25 })];
const m3 = (o = {}) => pc({ cpu: 6, sysCpu: 6, cores: 14, chip: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Max, Version 26.5)', ...o });
test('M3 Max avec quatre vidéos HD : presque toute la réserve', () => {
  const r = run([out({ gpuMs: 1.4, workMs: 0.4, vids: hd4 })], m3());
  assert.equal(r.label, 'bonne'); assert.ok(r.pct >= 85, `marge ${r.pct} %`);
});
test('même charge sur une puce inconnue : la capacité reste prudente', () => {
  const a = run([out({ vids: hd4 })], m3()), b = run([out({ vids: hd4 })], m3({ chip: 'ANGLE (Intel, Intel(R) UHD Graphics)' }));
  assert.ok(b.pct < a.pct, `${b.pct} < ${a.pct}`); assert.match(b.main, /lecture de 4 vidéos/);
});
test('marge bonne : le point le plus chargé est nommé, autres logiciels compris', () => {
  const r = run([out({ gpuMs: 1.4, vids: hd4 })], m3({ sysCpu: 24, onBattery: true, battery: 15 }));
  assert.equal(r.label, 'bonne'); assert.equal(r.cause, '');
  assert.match(r.main, /processeur de l'ordinateur à 24 % \(la régie : 6 %, le reste : autres logiciels\), compté plus juste car la batterie est faible/);
});
test('rien de chargé : aucun « point le plus chargé » inventé', () => {
  const r = run([out({ gpuMs: 0, workMs: 0, vids: [] })], pc({ cpu: 0, sysCpu: 0, mem: 0 }));
  assert.equal(r.pct, 100); assert.equal(r.main, '');
});
