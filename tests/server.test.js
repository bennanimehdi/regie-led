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

test('vidéo 4K importée : copie allégée servie à part, supprimée avec l’original', async t => {
  if (!srv.optimiser.available) return t.skip('convertisseur absent');
  const { execFileSync } = await import('node:child_process');
  const { createRequire } = await import('node:module');
  const ff = createRequire(import.meta.url)('ffmpeg-static');
  // Vidéo d'essai 4K fabriquée en mémoire (MP4 fragmenté écrit sur la sortie de ffmpeg).
  const bytes = execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=3840x2160:rate=30', '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'], { maxBuffer: 64 << 20 });
  await fetch(srv.url + '/api/optimise', { method: 'POST', body: JSON.stringify({ comp: { w: 1026, h: 769 } }) });
  const up = await (await fetch(srv.url + '/api/media?name=' + encodeURIComponent('Boucle 4K.mp4'), { method: 'POST', body: bytes })).json();
  assert.equal(up.name, 'Boucle 4K.mp4');
  let f;
  let st;
  for (let i = 0; i < 900 && !(f?.url && !f.job) && !f?.error; i++) { await new Promise(r => setTimeout(r, 100)); st = await (await get('/api/optimise')).json(); f = st.files['Boucle 4K.mp4']; }
  assert.ok(f?.url, 'copie prête — état du convertisseur : ' + JSON.stringify(st));
  assert.deepEqual([f.w, f.h, f.ow, f.oh], [1920, 1080, 3840, 2160]);
  const r = await fetch(srv.url + f.url, { headers: { Range: 'bytes=0-99' } });
  assert.equal(r.status, 206); assert.equal(r.headers.get('content-type'), 'video/mp4');
  assert.equal((await get('/media-opt/..%2f..%2fdata%2fshow.json')).status, 404);
  assert.equal((await get('/media-opt/inconnu.mp4')).status, 404);
  const list = await (await get('/api/media')).json();
  assert.ok(!list.some(m => m.name.startsWith('.')), 'la copie n’apparaît pas dans la médiathèque');
  await fetch(srv.url + '/api/media?name=' + encodeURIComponent('Boucle 4K.mp4'), { method: 'DELETE' });
  assert.equal((await fetch(srv.url + f.url)).status, 404, 'copie supprimée avec l’original');
});

test('problème signalé : preuves rangées, réunies dans un zip lisible, noms piégés refusés', async () => {
  const put = (id, f, body) => fetch(`${srv.url}/api/probleme?id=${encodeURIComponent(id)}&f=${encodeURIComponent(f)}`, { method: 'POST', body });
  assert.equal((await put('2026-12-16-21-00-00', 'etat.json', JSON.stringify({ heure: '21:00:00', journal: 'vieux' }))).status, 200);
  assert.equal((await put('2026-12-16-21-00-00', 'sortie-main-apres.webm', Buffer.alloc(5000, 7))).status, 200);
  assert.equal((await put('2026-12-16-21-00-00', 'remarque.txt', 'Écran figé à gauche')).status, 200);
  for (const [id, f] of [['../x', 'etat.json'], ['a', '../../show.json'], ['a', 'x.js'], ['', 'etat.json']]) assert.equal((await put(id, f, 'x')).status, 400, id + ' / ' + f);
  const [pb] = await (await get('/api/probleme')).json();
  assert.equal(pb.note, 'Écran figé à gauche'); assert.equal(pb.videos, 1);
  await fetch(srv.url + '/api/journal?id=vieux', { method: 'POST', body: '{"k":"debut"}\n' });

  const r = await get('/api/diagnostic?id=actuel'); assert.equal(r.status, 200);
  const input = Buffer.from(await r.arrayBuffer());
  // Relu par un autre outil que le nôtre, donné directement (sans fichier) : tar sait lire les zip sur Mac et Windows ; Python sur Linux.
  const { execFileSync } = await import('node:child_process'), out = path.join(tmp, 'zip'); fs.mkdirSync(out);
  if (process.platform === 'linux') execFileSync('python3', ['-I', '-c', 'import io, sys, zipfile; zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).extractall(sys.argv[1])', out], { input });
  else execFileSync(process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar', ['-xf', '-', '-C', out], { input });
  assert.equal(fs.readFileSync(path.join(out, 'problemes', '2026-12-16-21-00-00', 'remarque.txt'), 'utf8'), 'Écran figé à gauche');
  assert.equal(fs.readFileSync(path.join(out, 'problemes', '2026-12-16-21-00-00', 'sortie-main-apres.webm')).length, 5000);
  assert.ok(fs.existsSync(path.join(out, 'journaux', 'vieux.jsonl'))); assert.ok(fs.existsSync(path.join(out, 'show.json')));
});

test('somme de contrôle du zip : la version de secours donne le même résultat', async () => {
  const { crc } = await import('../diagnostic.js'); assert.equal(crc(Buffer.from('123456789')), 0xcbf43926);
});

test('problèmes signalés : seuls les 20 derniers sont gardés', async () => {
  for (let i = 10; i < 35; i++) await fetch(`${srv.url}/api/probleme?id=2027-01-01-00-00-${i}&f=etat.json`, { method: 'POST', body: '{}' });
  const all = await (await get('/api/probleme')).json();
  assert.equal(all.length, 20); assert.equal(all[0].id, '2027-01-01-00-00-34');
});

test('port déjà pris : le serveur refusé ne touche pas au disque (copie de vidéo en cours)', async () => {
  const d = path.join(mediaDir, '.optimise'), f = path.join(d, '.en-cours-essai.mp4'); fs.mkdirSync(d, { recursive: true });
  await new Promise(r => setTimeout(r, 3500));                                  // ménage du vrai serveur déjà passé
  fs.writeFileSync(f, 'x');
  await assert.rejects(startServer({ root, dataDir, mediaDir, port: srv.port, trash: async () => {} }), { code: 'EADDRINUSE' });
  await new Promise(r => setTimeout(r, 3500));
  assert.ok(fs.existsSync(f), 'la copie en cours est toujours là');
});
