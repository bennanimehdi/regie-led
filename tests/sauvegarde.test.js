// Shows, médias et documents jamais perdus ni mélangés (docs/registre-bugs.md, A1 à A7 et S2 à S10). Chaque essai échouait avant la correction.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../serve.js';
import * as M from '../js/model.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), base = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-sauvegarde-')), open = [];
after(async () => { for (const s of open) await s.close(); fs.rmSync(base, { recursive: true, force: true }); });
let n = 0;
async function demarrer(prepare) {
  const d = path.join(base, 'd' + n++), data = path.join(d, 'data'), media = path.join(d, 'media');
  fs.mkdirSync(data, { recursive: true }); fs.mkdirSync(media, { recursive: true }); prepare?.(data, media);
  const s = await startServer({ root, dataDir: data, mediaDir: media, port: 0, ffmpeg: '/inexistant', trash: async f => fs.rmSync(f, { recursive: true }) }); open.push(s);
  const appel = async (p, o) => { const r = await fetch(s.url + p, o); return { st: r.status, h: r.headers, b: await r.json().catch(() => null) }; };
  return { s, data, media, appel, renommer: (de, a) => appel(`/api/rename?kind=media&name=${encodeURIComponent(de)}&to=${encodeURIComponent(a)}`, { method: 'POST' }) };
}
const envoi = (url, corps, attente) => new Promise((ok, ko) => { const r = http.request(url, { method: 'POST' }, x => { let t = ''; x.on('data', c => { t += c; }).on('end', () => ok(JSON.parse(t))); }); r.on('error', ko); r.write(corps.slice(0, 5)); setTimeout(() => r.end(corps.slice(5)), attente); });
const jpg = x => Buffer.concat([Buffer.from([255, 216]), Buffer.from(x)]);

test('A1 : enregistrements qui se chevauchent, le dernier demandé gagne et le fichier reste lisible', async () => {
  const { data, appel } = await demarrer();
  for (let i = 0; i < 25; i++) {
    const a = appel('/api/show', { method: 'PUT', body: JSON.stringify({ v: 'A' + i, p: 'a'.repeat(1.5e6) }) }); await new Promise(r => setTimeout(r, i % 6));
    const b = appel('/api/show', { method: 'PUT', body: JSON.stringify({ v: 'B' + i, p: 'b'.repeat(7e5) }) });
    assert.deepEqual([(await a).st, (await b).st], [200, 200]);
    assert.match(JSON.parse(fs.readFileSync(path.join(data, 'show.json'), 'utf8')).v, /^[AB]\d+$/);
  }
  assert.deepEqual(fs.readdirSync(data).filter(f => /\.tmp/.test(f)), [], 'aucun fichier temporaire oublié');
});

test('A1 : show illisible au démarrage, la dernière sauvegarde valide est rendue et le fichier abîmé est gardé', async () => {
  const { data, appel } = await demarrer(d => { fs.mkdirSync(path.join(d, 'backups')); fs.writeFileSync(path.join(d, 'show.json'), '{"v":1}{'); fs.writeFileSync(path.join(d, 'show.json.bak'), ''); fs.writeFileSync(path.join(d, 'backups', 'show-20260101-1000.json'), '{"v":"ancien"}'); fs.writeFileSync(path.join(d, 'backups', 'show-20260102-1000.json'), '{"v":"recent"}'); });
  const r = await appel('/api/show'); assert.equal(r.st, 200); assert.equal(r.b.v, 'recent'); assert.ok(r.h.get('x-regie-secours'), 'la régie sait que c’est une sauvegarde');
  assert.equal((await appel('/api/show', { method: 'PUT', body: '{"v":2}' })).st, 200);
  assert.ok(fs.readdirSync(data).some(f => /^show-abime-/.test(f)), 'fichier abîmé gardé de côté');
  assert.equal(fs.readFileSync(path.join(data, 'show.json.bak'), 'utf8'), '', 'le fichier abîmé ne remplace pas la sauvegarde');
});

test('A4 : deux envois du même nom en même temps, deux fichiers', async () => {
  const { s, media } = await demarrer();
  const r = await Promise.all([envoi(s.url + '/api/media?name=fond.png', 'PREMIERE', 150), envoi(s.url + '/api/media?name=fond.png', 'SECONDE', 160)]);
  assert.deepEqual(r.map(x => fs.readFileSync(path.join(media, x.name), 'utf8')), ['PREMIERE', 'SECONDE']);
});

test('A5 : deux documents de même nom de base restent séparés ; réimporter le même le remplace', async () => {
  const { appel, s } = await demarrer();
  const doc = async (tok, name, x) => { await appel(`/api/doc-page?tok=${tok}&i=1`, { method: 'POST', body: jpg(x) }); return (await appel(`/api/doc-done?tok=${tok}&name=${name}`, { method: 'POST' })).b; };
  const page = async id => (await (await fetch(`${s.url}/doc/${encodeURIComponent(id)}/001.jpg`)).text()).slice(-4);
  const a = await doc('aaaaaa', 'Programme.pdf', 'PDF1'), b = await doc('bbbbbb', 'Programme.docx', 'WORD');
  assert.notEqual(a.id, b.id); assert.deepEqual([await page(a.id), await page(b.id)], ['PDF1', 'WORD']);
  const c = await doc('cccccc', 'Programme.pdf', 'PDF2'); assert.equal(c.id, a.id); assert.equal(await page(a.id), 'PDF2'); assert.equal((await appel('/api/docs')).b.length, 2);
  // S10 : une page changée ne reste pas affichée une heure
  assert.match((await fetch(`${s.url}/doc/Programme/001.jpg`)).headers.get('cache-control'), /no-cache/);
});

test('A6 et A7 : affiche de repos protégée du nettoyage ; un long import n’est pas coupé', async () => {
  const { s, appel } = await demarrer((d, m) => fs.writeFileSync(path.join(m, 'repos.png'), 'r'));
  const show = M.defaultShow(), o = M.newOutput(show, 'Retour'); o.mode = 'retour'; o.idle = { src: '/media/repos.png', type: 'image', name: 'repos' }; show.outputs.push(o);
  await appel('/api/show', { method: 'PUT', body: JSON.stringify(show) });
  assert.equal((await appel('/api/storage')).b.media[0].used, true); assert.equal(s.server.requestTimeout, 0);
});

test('S2 : un fichier illisible ne vide pas la médiathèque', { skip: process.platform === 'win32' && 'liens réservés aux administrateurs' }, async () => {
  const { appel } = await demarrer((d, m) => { fs.writeFileSync(path.join(m, 'ok.png'), 'x'); fs.symlinkSync('/nulle/part.mp4', path.join(m, 'lien.mp4')); });
  assert.deepEqual((await appel('/api/media')).b.map(x => x.name), ['ok.png']);
});

test('S3 : tout fichier listé peut être lu, renommé et supprimé', async () => {
  const noms = [' espace.png', 'e\u0301te\u0301.png', '100% #1.png', ...(process.platform === 'win32' ? [] : ['Intro "live" ?.png'])];
  const { appel, s, media, renommer } = await demarrer((d, m) => { for (const x of noms) fs.writeFileSync(path.join(m, x), x); });
  for (const m of (await appel('/api/media')).b) assert.equal((await fetch(s.url + m.url)).status, 200, m.name);
  assert.equal((await renommer(' espace.png', 'propre')).b.name, 'propre.png');
  assert.equal((await appel('/api/media?name=' + encodeURIComponent('e\u0301te\u0301.png'), { method: 'DELETE' })).st, 200);
  assert.ok(!fs.readdirSync(media).some(f => f.normalize('NFC') === 'été.png'));
  for (const p of ['../data/x.png', '.cache.png', 'a/b.png']) assert.equal((await fetch(s.url + '/media/' + encodeURIComponent(p))).status, 404);
});

test('S4 et C1 : renommer garde les anciens noms valables ; changer seulement la casse est possible', async () => {
  const { appel, s, renommer } = await demarrer((d, m) => { fs.writeFileSync(path.join(m, 'k.png'), 'DUP'); fs.writeFileSync(path.join(m, 'kk.png'), 'DUP'); fs.writeFileSync(path.join(m, 'fond.png'), 'AUTRE'); });
  const lire = async x => { const r = await fetch(s.url + '/media/' + x); return r.status === 200 ? r.text() : r.status; };
  await appel('/api/storage/dedupe', { method: 'POST' }); assert.equal(await lire('kk.png'), 'DUP');
  await renommer('k.png', 'nouveau'); assert.deepEqual([await lire('nouveau.png'), await lire('kk.png'), await lire('k.png')], ['DUP', 'DUP', 'DUP']);
  await renommer('fond.png', 'kk'); assert.equal(await lire('kk.png'), 'AUTRE');
  const show = M.emptyShow(), c = M.newClip('image', { src: '/media/kk.png' }); show.clips[c.id] = c; show.cells[show.layers[0].id][0] = c.id;
  await appel('/api/show', { method: 'PUT', body: JSON.stringify(show) });
  assert.equal((await appel('/api/storage')).b.media.find(m => m.name === 'kk.png').used, true);
  assert.equal((await renommer('nouveau.png', 'Nouveau')).b.name, 'Nouveau.png');
});

test('S5 : les redirections de noms sont sur le disque avant la suppression des doublons, et à la fermeture', async () => {
  const { appel, data, s, renommer } = await demarrer((d, m) => { fs.writeFileSync(path.join(m, 'a.png'), 'DUP'); fs.writeFileSync(path.join(m, 'ab.png'), 'DUP'); });
  const alias = () => JSON.parse(fs.readFileSync(path.join(data, 'fichiers.json'), 'utf8')).alias;
  await appel('/api/storage/dedupe', { method: 'POST' }); assert.equal(alias()['ab.png'], 'a.png');
  await renommer('a.png', 'z'); open.splice(open.indexOf(s), 1); await s.close(); assert.deepEqual({ ...alias() }, { 'ab.png': 'z.png', 'a.png': 'z.png' });
});

test('S8 : les restes d’imports interrompus depuis plus d’un jour sont effacés, pas ceux en cours', async () => {
  const vieux = new Date(Date.now() - 2 * 86400000), chemins = [];
  const { s } = await demarrer((d, m) => {
    fs.mkdirSync(path.join(d, 'presentations')); fs.mkdirSync(path.join(d, 'pages-vieux1'));
    for (const f of [path.join(m, '.envoi-1'), path.join(d, 'presentations', 'x.pptx.envoi')]) fs.writeFileSync(f, 'x');
    chemins.push(path.join(m, '.envoi-1'), path.join(d, 'presentations', 'x.pptx.envoi'), path.join(d, 'pages-vieux1')); for (const c of chemins) fs.utimesSync(c, vieux, vieux);
    chemins.push(path.join(m, '.envoi-2')); fs.writeFileSync(path.join(m, '.envoi-2'), 'x');
  });
  await s.leftovers(); assert.deepEqual(chemins.map(c => fs.existsSync(c)), [false, false, false, true]);
});

test('C4 et C5 : un show abîmé s’ouvre quand même ; un show neuf a tous ses champs', () => {
  const z = { id: 'z', src: { x: 0, y: 0, w: 9, h: 9 }, dst: [null, [1, 1], [2, 2], [3, 3]] };
  for (const bad of [{ layers: [{ id: 'a' }], scenes: [null] }, { layers: [null] }, { layers: [{ id: 'a' }], slices: [z] }, { layers: [{ id: 'a' }], scenes: [{ layers: [null] }], outputs: [null], keys: [null] }]) assert.ok(M.normalizeShow(bad).layers.length >= 1);
  assert.deepEqual(Object.keys(M.normalizeShow(JSON.parse(JSON.stringify(M.normalizeShow(null))))).filter(k => !(k in M.normalizeShow(null))), []);
});

/** Windows refuse une opération sur les fichiers qui correspondent à `re` (antivirus, OneDrive), `fois` fois de suite. */
function refus(op, re, fois = Infinity) {
  const vrai = fsp[op]; let k = 0;
  fsp[op] = async (a, ...r) => { if (re.test(String(a)) && k++ < fois) throw Object.assign(new Error('EPERM simulé'), { code: 'EPERM' }); return vrai.call(fsp, a, ...r); };
  return () => { fsp[op] = vrai; return k; };
}
const importer = appel => async (tok, name, x) => { await appel(`/api/doc-page?tok=${tok}&i=1`, { method: 'POST', body: jpg(x) }); return appel(`/api/doc-done?tok=${tok}&name=${encodeURIComponent(name)}`, { method: 'POST' }); };

test('R2 : remplacer un document refusé par Windows garde l’ancien ; un refus passager réussit ; une coupure se répare', async () => {
  const { appel, data, s } = await demarrer(), doc = importer(appel), page = () => fs.readFileSync(path.join(data, 'documents', 'Menu', '001.jpg'), 'latin1').slice(-3);
  await doc('aaaaaa', 'Menu.pdf', 'UN1');
  let fin = refus('rename', /pages-[0-9a-f]{16}$/); const r = await doc('bbbbbb', 'Menu.pdf', 'DE2'); fin(); assert.equal(r.st, 500); assert.equal(page(), 'UN1', 'ancien document intact');
  fin = refus('rename', /pages-[0-9a-f]{16}$/, 2); assert.equal((await doc('cccccc', 'Menu.pdf', 'TR3')).st, 200); fin(); assert.equal(page(), 'TR3');
  assert.deepEqual(fs.readdirSync(data).filter(f => /^ancien|^pages-[0-9a-f]{16}$/.test(f)), [], 'rien d’oublié');
  fs.renameSync(path.join(data, 'documents', 'Menu'), path.join(data, 'ancien-document-Menu')); await s.leftovers(); assert.equal(page(), 'TR3', 'remis en place après une coupure');
});

test('R5 : un document importé par une ancienne version est toujours remplacé (accents décomposés, nom changé)', async () => {
  const { appel } = await demarrer(d => { for (const [id, name] of [['Soirée', 'Soirée.pdf'.normalize('NFD')], ['Menu', 'Carte du soir']]) { fs.mkdirSync(path.join(d, 'documents', id), { recursive: true }); fs.writeFileSync(path.join(d, 'documents', id, 'meta.json'), JSON.stringify({ id, name, pages: 1 })); fs.writeFileSync(path.join(d, 'documents', id, '001.jpg'), jpg('OLD')); } }), doc = importer(appel);
  assert.equal((await doc('aaaaaa', 'Soirée.pdf', 'NEUF')).b.id, 'Soirée'); assert.equal((await doc('bbbbbb', 'Menu.pdf', 'NEUF')).b.id, 'Menu');
  await appel('/api/rename?kind=doc&name=Menu&to=Autre', { method: 'POST' }); assert.equal((await doc('cccccc', 'Menu.pdf', 'NEUF')).b.id, 'Menu'); assert.notEqual((await doc('dddddd', 'Menu.docx', 'NEUF')).b.id, 'Menu');
});

test('R6 : show abîmé et écriture refusée, rien ne disparaît ; un bon show illisible un instant n’est pas déclaré abîmé', async () => {
  const a = await demarrer(d => { fs.writeFileSync(path.join(d, 'show.json'), '{"v":'); fs.writeFileSync(path.join(d, 'show.json.bak'), '{"v":"bak","layers":[]}'); });
  const fin = refus('rename', /show\.json\..*tmp$/); assert.notEqual((await a.appel('/api/show', { method: 'PUT', body: '{"v":2}' })).st, 200); fin();
  assert.equal((await a.appel('/api/show')).b.v, 'bak'); fs.rmSync(path.join(a.data, 'show.json')); assert.equal((await a.appel('/api/show')).b.v, 'bak', 'show disparu : la sauvegarde sert');
  const b = await demarrer(d => fs.writeFileSync(path.join(d, 'show.json'), '{"v":"bon"}')), f2 = refus('readFile', /show\.json$/, 2);
  assert.equal((await b.appel('/api/show', { method: 'PUT', body: '{"v":2}' })).st, 200); f2();
  assert.ok(!fs.readdirSync(b.data).some(f => /abime/.test(f))); assert.equal(JSON.parse(fs.readFileSync(path.join(b.data, 'show.json.bak'), 'utf8')).v, 'bon');
});

test('R7 et R8 : redirection écrite dès le renommage ; un doublon tenu par Windows n’empêche pas les autres', async () => {
  const { appel, data, media, renommer } = await demarrer((d, m) => { for (const f of ['a', 'ab', 'abc']) fs.writeFileSync(path.join(m, f + '.png'), 'DUP'); });
  await renommer('a.png', 'z'); assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'fichiers.json'), 'utf8')).alias['a.png'], 'z.png');
  const garde = (await appel('/api/storage')).b.dups[0].drop, fin = refus('rm', new RegExp(garde[0].replace('.', '\\.') + '$')); const r = await appel('/api/storage/dedupe', { method: 'POST' }); fin();
  assert.equal(r.st, 200); assert.ok(!fs.existsSync(path.join(media, garde[1])), 'le suivant est supprimé');
});
