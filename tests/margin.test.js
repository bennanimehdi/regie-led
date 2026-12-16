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
test('plusieurs 4K : cause et conseil nomment la vidéo ; le décodage seul n’annonce jamais la limite', () => {
  const r = run([out({ vids: [vid(), ...[1, 2, 3, 4, 5, 6].map(i => vid({ id: 'k' + i, name: 'Fond 4K', w: 3840, h: 2160 }))] })], pc());
  assert.equal(r.level, 'warn'); assert.match(r.cause, /7 vidéos.*Fond 4K.*3840×2160/); assert.match(r.advice, /allège « Fond 4K »/);
});
test('décodage par le processeur : moins de capacité, menu conseillé', () => {
  const r = run([out({ vids: [1, 2, 3, 4, 5].map(i => vid({ id: 'v' + i })) })], pc({ hwDecode: false, cores: 8 }));
  assert.equal(r.level, 'warn'); assert.match(r.advice, /Décoder les vidéos avec la carte graphique/);
});
test('autres logiciels, batterie, chaleur, disque', () => {
  assert.match(run([out()], pc({ sysCpu: 94 })).cause, /autres logiciels/);
  const b = run([out()], pc({ onBattery: true })); assert.equal(b.label, 'bonne'); assert.match(b.note, /chargeur/);      // rappelé, sans alarmer
  assert.match(run([out()], pc({ thermal: 'serious' })).cause, /chaud/);
  assert.match(run([out({ vids: [vid({ ahead: 0.1 })] })], pc()).cause, /« Boucle ».*OneDrive/);
});
test('une seconde de saccades au lancement d’un clip ne déclenche rien ; des saccades qui durent, si', () => {
  const st = newMargin(); run([out()], pc(), 16, st);
  const one = marginStep(st, { outs: [out({ late: 8, fps: 40 })], machine: pc() }, 2e6);
  assert.equal(one.level, 'ok');
  const r = run([out({ late: 5 })], pc(), 10, st, 3e6);
  assert.equal(r.level, 'bad'); assert.match(r.cause, /ne viennent pas de la régie/); assert.equal(r.alerts, 1);
});
test('ouverture de la sortie hachée, ou écran 120 Hz à 90 i/s : pas d’alerte', () => {
  const st = newMargin(); run([out({ fps: 20, late: 9 })], pc(), 5, st);
  assert.equal(run([out()], pc(), 12, st).alerts, 0);
  assert.equal(run([out({ ref: 120, fps: 90 })], pc()).label, 'bonne');
});
test('au plus un message toutes les 2 minutes', () => {
  assert.equal(run([out({ gpuMs: 15.5 })], pc(), 100).alerts, 1);
});
