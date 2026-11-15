/* Tests d'intégration du serveur local (serve.js) : node --test tests/
 * Le serveur est démarré sur un port libre avec des dossiers data/ et media/ temporaires : les vraies données ne sont jamais touchées. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../serve.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-led-test-'));
const dataDir = path.join(tmp, 'data'), mediaDir = path.join(tmp, 'media');
fs.mkdirSync(dataDir); fs.mkdirSync(mediaDir);
let srv;

before(async () => { srv = await startServer({ root, dataDir, mediaDir, port: 0, trash: async () => {} }); });
after(async () => { await srv?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const get = p => fetch(srv.url + p);

test('la régie et la sortie sont servies', async () => {
  for (const p of ['/', '/output.html', '/js/app.js', '/js/model.js']) {
    const r = await get(p);
    assert.equal(r.status, 200, p);
  }
  assert.match(await (await get('/')).text(), /<html/i);
});

test('aucun fichier hors de la liste n’est servi (données, sources, remontée de dossier)', async () => {
  for (const p of ['/package.json', '/serve.js', '/data/show.json', '/electron/main.js', '/js/../serve.js', '/%2e%2e/package.json', '/media/..%2f..%2fpackage.json']) {
    const r = await get(p);
    assert.notEqual(r.status, 200, p + ' ne doit pas être servi');
  }
});

test('premier lancement : pas encore de show → null', async () => {
  const r = await get('/api/show');
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'null');
});

test('enregistrer puis relire le show', async () => {
  const show = { name: 'Essai CI', layers: [{ id: 'a', name: 'A' }], cols: 4, clips: {}, cells: { a: [null, null, null, null] } };
  const w = await fetch(srv.url + '/api/show', { method: 'PUT', body: JSON.stringify(show) });
  assert.equal(w.status, 200);
  assert.deepEqual(await (await get('/api/show')).json(), show);
  assert.ok(fs.existsSync(path.join(dataDir, 'show.json')));
});

test('un JSON invalide est refusé et n’écrase pas le show', async () => {
  const before = await (await get('/api/show')).text();
  const w = await fetch(srv.url + '/api/show', { method: 'PUT', body: '{ pas du json' });
  assert.ok(w.status >= 400);
  assert.equal(await (await get('/api/show')).text(), before);
});

test('un site tiers ne peut pas écrire (origine refusée)', async () => {
  const w = await fetch(srv.url + '/api/show', { method: 'PUT', headers: { origin: 'https://exemple.com' }, body: '{}' });
  assert.equal(w.status, 403);
});

test('médiathèque : envoi, liste, pas de doublon', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const up = await (await fetch(srv.url + '/api/media?name=pixel.png', { method: 'POST', body: png })).json();
  assert.equal(up.ok, true);
  const again = await (await fetch(srv.url + '/api/media?name=copie.png', { method: 'POST', body: png })).json();
  assert.equal(again.dup, true, 'le même fichier envoyé deux fois doit être reconnu');
  const list = await (await get('/api/media')).json();
  assert.ok(JSON.stringify(list).includes(up.name));
  const r = await get(up.url);
  assert.equal(r.status, 200);
});

test('un type de fichier non pris en charge est refusé', async () => {
  const r = await fetch(srv.url + '/api/media?name=virus.exe', { method: 'POST', body: 'x' });
  assert.equal(r.status, 400);
});

test('version des fichiers (rechargement de la sortie)', async () => {
  const v = await (await get('/api/version')).json();
  assert.ok(v.v > 0);
});
