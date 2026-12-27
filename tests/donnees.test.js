// Shows et médias jamais perdus (audit du 26/12, docs/registre-bugs.md). Chaque essai échouait avant la correction.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../serve.js';
import * as M from '../js/model.js';
import { docPageUrl } from '../js/sources.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), base = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-donnees-')), open = [];
after(async () => { for (const s of open) await s.close(); fs.rmSync(base, { recursive: true, force: true }); });
let n = 0;
async function demarrer(prepare) {
  const d = path.join(base, 'd' + n++), data = path.join(d, 'data'), media = path.join(d, 'media');
  fs.mkdirSync(data, { recursive: true }); fs.mkdirSync(media, { recursive: true }); prepare?.(data, media);
  const s = await startServer({ root, dataDir: data, mediaDir: media, port: 0, ffmpeg: '/inexistant', trash: async f => fs.rmSync(f, { recursive: true }) }); open.push(s);
  const appel = async (p, o) => { const r = await fetch(s.url + p, o); return { st: r.status, h: r.headers, b: await r.json().catch(() => null) }; };
  return { data, media, appel, poster: (p, body) => appel(p, { method: 'POST', body }) };
}
const vieux = (media, nom, txt = nom) => fs.writeFileSync(path.join(media, nom), txt), index = (data, noms) => fs.writeFileSync(path.join(data, 'fichiers.json'), JSON.stringify({ media: Object.fromEntries(noms.map(x => [x, { lastUsed: 1 }])) }));
const show = src => JSON.stringify({ layers: [{ id: 'l' }], clips: { a: { type: 'video', src } } });

test('show abîmé : le nettoyage garde les médias que cite la sauvegarde ; rien de lisible : il refuse', async () => {
  const a = await demarrer((data, media) => { vieux(media, 'mur.mp4'); vieux(media, 'autre.mp4'); index(data, ['mur.mp4', 'autre.mp4']); fs.writeFileSync(path.join(data, 'show.json'), '{abime'); fs.writeFileSync(path.join(data, 'show.json.bak'), show('/media/mur.mp4')); });
  const r = await a.poster('/api/storage/clean?days=30'); assert.deepEqual(r.b.files.map(f => f.name), ['autre.mp4']); assert.ok(fs.existsSync(path.join(a.media, 'mur.mp4')));
  const b = await demarrer((data, media) => { vieux(media, 'mur.mp4'); index(data, ['mur.mp4']); fs.writeFileSync(path.join(data, 'show.json'), '{abime'); });
  assert.equal((await b.poster('/api/storage/clean?days=30')).st, 409); fs.writeFileSync(path.join(b.data, 'show.json'), 'null'); assert.equal((await b.poster('/api/storage/clean?days=30')).st, 409, '« null » n’est pas un show'); assert.ok(fs.existsSync(path.join(b.media, 'mur.mp4')));
});
const jpg = Buffer.concat([Buffer.from([255, 216]), Buffer.from('page')]);
async function ranger(a, tok, nom) { await a.poster(`/api/doc-page?tok=${tok}&i=1`, jpg); return a.poster(`/api/doc-done?tok=${tok}&name=${encodeURIComponent(nom)}`); }
test('document au nom piégé : les autres documents restent, un emoji n’est jamais coupé en deux', async () => {
  const a = await demarrer(), docs = path.join(a.data, 'documents'), la = d => fs.existsSync(path.join(docs, d, 'meta.json'));
  await ranger(a, 'aaaaaa', 'Contrat.pdf'); await ranger(a, 'bbbbbb', 'Menu.pdf'); for (const [t, x] of [['cccccc', '..pdf'], ['dddddd', '...pdf'], ['eeeeee', '.cache.pdf']]) await ranger(a, t, x);
  assert.ok(la('Contrat') && la('Menu'), 'documents d’avant toujours là'); assert.ok(fs.readdirSync(docs).every(d => !d.startsWith('.')));
  const r = (await ranger(a, 'ffffff', 'a'.repeat(59) + '🎉🎉.pdf')).b; assert.ok(r.id.isWellFormed()); assert.equal((await fetch(open.at(-1).url + docPageUrl(r.id, 0))).status, 200);
  assert.doesNotThrow(() => docPageUrl('x\ud83c', 0)); assert.equal(docPageUrl('x\ud83c', 0), '/doc/x%EF%BF%BD/001.jpg');
});
test('ancien nom d’un média renommé : un nouveau fichier ne le prend pas ; le média peut retrouver le sien', async () => {
  const a = await demarrer(); await a.poster('/api/media?name=clip.mp4', 'MARIAGE'); await a.poster('/api/rename?kind=media&name=clip.mp4&to=mariage');
  const r = await a.poster('/api/media?name=clip.mp4', 'AUTRE CLIENT'); assert.equal(r.b.name, 'clip (2).mp4');
  assert.equal(await (await fetch(open.at(-1).url + '/media/clip.mp4')).text(), 'MARIAGE', 'l’ancien show lit toujours sa vidéo');
  assert.equal((await a.poster('/api/rename?kind=media&name=mariage.mp4&to=clip')).b.name, 'clip.mp4');
});
test('show remplacé par un autre : une copie à part, hors de la rotation', async () => {
  const a = await demarrer(), r = await a.poster('/api/show/copie?motif=remplace', JSON.stringify({ v: 'A3' })); assert.equal(r.st, 200);
  assert.equal(JSON.parse(fs.readFileSync(path.join(a.data, 'backups', r.b.name), 'utf8')).v, 'A3'); assert.match(r.b.name, /^remplace-/); assert.equal((await a.poster('/api/show/copie', '{x')).st, 400);
  for (let i = 0; i < 63; i++) await a.poster('/api/show/copie?motif=' + (i % 2 ? 'ecarte' : 'remplace'), '{}'); assert.equal(fs.readdirSync(path.join(a.data, 'backups')).length, 60);
});
test('PowerPoint renommé : les autres shows le retrouvent ; changer seulement la casse est permis', async () => {
  const a = await demarrer(data => { fs.mkdirSync(path.join(data, 'presentations')); fs.writeFileSync(path.join(data, 'presentations', 'Q.pptx'), 'x'); fs.writeFileSync(path.join(data, 'show.json'), JSON.stringify({ layers: [{ id: 'l' }], clips: { a: { type: 'ppt', ppt: 'Q.pptx' } } })); });
  assert.equal((await a.poster('/api/rename?kind=ppt&name=Q.pptx&to=Vente')).b.name, 'Vente.pptx');
  const s = (await a.appel('/api/storage')).b; assert.equal(s.ppt[0].name, 'Vente.pptx'); assert.equal(s.ppt[0].used, true);
  assert.equal((await a.poster('/api/rename?kind=ppt&name=Vente.pptx&to=vente')).b.name, 'vente.pptx');
});
test('show sans calques mais avec des scènes : ses scènes sont gardées ; numéro d’enregistrement conservé', () => {
  const s = M.normalizeShow({ name: 'Gala', rev: 'r1', layers: [], scenes: [{ id: 's9', name: 'Dîner', layers: [{ id: 'k', name: 'Fond' }], cells: { k: [null] }, cols: 5 }] });
  assert.equal(s.name, 'Gala'); assert.equal(s.scenes[0].name, 'Dîner'); assert.equal(s.layers[0].id, 'k'); assert.equal(s.cols, 5); assert.equal(s.rev, 'r1');
  assert.equal(M.normalizeShow(null).rev, ''); assert.equal(M.normalizeShow({ ...s, rev: 4 }).rev, '');
});
