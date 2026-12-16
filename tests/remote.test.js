/* Télécommande Wi-Fi (remote.js) et QR code (js/qr.js) : accès, ordres, coupures. Dossiers temporaires, port libre, 127.0.0.1 seulement. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../serve.js';
import { cleanOrder, addresses } from '../remote.js';
import { qr } from '../js/qr.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-led-rc-'));
const opts = { root, dataDir: path.join(tmp, 'data'), mediaDir: path.join(tmp, 'media'), port: 0, remote: { host: '127.0.0.1', port: 0 }, trash: async () => {} };
let srv, info, lan;
const set = async body => { const r = await fetch(srv.url + '/api/telecommande', { method: 'POST', body: JSON.stringify(body) }); info = await r.json(); lan = `http://127.0.0.1:${info.port}`; return info; };
const phone = (p, o = {}) => fetch(lan + p, { ...o, headers: { 'X-Cle': info.key, ...o.headers } });
const send = (o, t = Date.now()) => phone('/api/ordre', { method: 'POST', body: JSON.stringify({ ...o, t }) });
/** Lit un flux ligne par ligne jusqu'à ce que `want` soit vrai. */
function reader(r) {
  const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
  return { close: () => rd.cancel().catch(() => {}), async until(want) { for (;;) { let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).replace(/^data: /, ''); buf = buf.slice(i + 1); if (l.startsWith('{') && want(JSON.parse(l))) return JSON.parse(l); } const { value, done } = await rd.read(); if (done) return null; buf += dec.decode(value, { stream: true }); } } };
}
const regie = async () => reader(await fetch(srv.url + '/api/telecommande/ordres', { headers: { origin: srv.url } }));

before(async () => { srv = await startServer(opts); });
after(async () => { await srv?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('éteinte par défaut, puis activée avec un code, gardé après un redémarrage', async () => {
  info = await (await fetch(srv.url + '/api/telecommande')).json();
  assert.equal(info.on, false); assert.equal(info.port, 0);
  await set({ on: true }); assert.ok(info.port > 0); assert.match(info.key, /^[A-Z2-9]{8}$/);
  const key = info.key; await srv.close(); srv = await startServer(opts);
  info = await (await fetch(srv.url + '/api/telecommande')).json(); lan = `http://127.0.0.1:${info.port}`;
  assert.equal(info.key, key); assert.ok(info.port > 0);
});

test('sans le bon code : aucune donnée, aucun ordre ; le reste du logiciel n\'est pas servi', async () => {
  assert.equal((await fetch(lan + '/')).status, 200);
  for (const p of ['/api/etat', '/api/mini/a', '/api/show', '/api/telecommande']) assert.equal((await fetch(lan + p)).status, 401, p);
  for (const p of ['/api/show', '/api/telecommande', '/api/journal']) assert.equal((await phone(p)).status, 404, p);
  for (const p of ['/index.html', '/js/app.js', '/media/x.mp4', '/data/telecommande.json', '/..%2fpackage.json', '/constructor', '/__proto__']) assert.equal((await fetch(lan + p)).status, 404, p);
  for (let i = 0; i < 20; i++) assert.equal((await fetch(lan + '/api/etat')).status, 401);
  assert.equal((await phone('/api/mini/a')).status, 404, 'ouvrir la page sans code ne bloque personne');
  for (let i = 0; i < 12; i++) await fetch(lan + '/api/etat', { headers: { 'X-Cle': 'AAAAAAAA' } });
  assert.equal((await phone('/api/mini/a')).status, 429, 'trop d\'essais : même le bon code attend');
  await set({ on: false }); await set({ on: true });                        // remise à zéro pour la suite
});

test('un site web ouvert sur l\'ordinateur ne peut ni lire le code ni se faire passer pour la régie', async () => {
  const bad = { origin: 'https://exemple.com' };
  assert.equal((await fetch(srv.url + '/api/telecommande', { headers: bad })).status, 403);
  assert.equal((await fetch(srv.url + '/api/telecommande/ordres', { headers: bad })).status, 403);
  assert.equal((await fetch(srv.url + '/api/telecommande/ordres')).status, 403);
  assert.equal((await fetch(srv.url + '/api/telecommande', { method: 'POST', headers: bad, body: '{"on":true}' })).status, 403);
});

test('ordre : refusé sans régie, transmis avec, jeté s\'il arrive trop tard', async () => {
  assert.equal((await send({ c: 'envoyer' })).status, 503);
  const r = await regie();
  assert.equal((await send({ c: 'clip', id: 'abc', a: 'sortie', intrus: 1 })).status, 200);
  const got = await r.until(o => o.c === 'clip'); assert.ok(Date.now() - got.at < 1000, 'daté'); delete got.at;
  assert.deepEqual(got, { c: 'clip', id: 'abc', a: 'sortie' });
  assert.equal((await send({ c: 'envoyer' }, Date.now() - 5000)).status, 409);
  assert.equal((await phone('/api/ordre', { method: 'POST', body: '{"c":"envoyer"}' })).status, 409, 'sans heure');
  assert.equal((await phone('/api/ordre', { method: 'POST', body: 'nimporte' })).status, 400);
  await r.close();
});

test('état et miniatures : reçus par le téléphone, qui apprend aussi que la régie est partie', async () => {
  const r = await regie(), p = reader(await phone('/api/etat'));
  assert.equal((await r.until(o => o.c === 'telephones' && o.n === 1)).n, 1);
  await fetch(srv.url + '/api/telecommande/etat', { method: 'POST', body: JSON.stringify({ show: 'Essai' }) });
  assert.equal((await p.until(m => m.etat)).etat.show, 'Essai');
  await fetch(srv.url + '/api/telecommande/mini?id=abc', { method: 'POST', body: Buffer.from([1, 2, 3]) });
  assert.equal((await (await phone('/api/mini/abc')).arrayBuffer()).byteLength, 3);
  const r2 = await regie();
  assert.ok(await r.until(o => o.c === 'remplacee'), 'l\'ancienne fenêtre de régie est prévenue');
  await r2.close(); assert.ok(await p.until(m => m.regie === false));
  await p.close();
});

test('mini écran : image demandée, fabriquée seulement si on regarde, jamais la même deux fois', async () => {
  assert.equal((await fetch(lan + '/api/image/sortie?n=0')).status, 401);
  const r = await regie(), first = phone('/api/image/sortie?n=0');
  assert.ok(await r.until(o => o.c === 'images' && o.on), 'la régie apprend qu\'un téléphone regarde');
  const put = b => fetch(srv.url + '/api/telecommande/image?v=sortie', { method: 'POST', body: Buffer.from(b) });
  await put([1, 2]); const a = await first; assert.equal(a.status, 200); assert.equal((await a.arrayBuffer()).byteLength, 2);
  const next = phone('/api/image/sortie?n=' + a.headers.get('x-n')); await put([1, 2, 3]);
  assert.equal((await (await next).arrayBuffer()).byteLength, 3);
  assert.equal((await phone('/api/image/prep?n=0')).status, 204, 'rien de nouveau : réponse vide après 2 s');
  assert.equal((await fetch(srv.url + '/api/telecommande/image?v=constructor', { method: 'POST', body: 'x' })).status, 404);
  assert.ok(await r.until(o => o.c === 'images' && !o.on), 'plus personne ne regarde : la régie arrête');
  await r.close();
});

test('régie figée (une question y est ouverte) : le téléphone est prévenu et ses ordres refusés', async () => {
  const r = await regie(), p = reader(await phone('/api/etat'));
  assert.equal((await send({ c: 'envoyer' })).status, 200);
  assert.ok(await p.until(m => m.regie === false), 'plus de signe de vie');
  assert.equal((await send({ c: 'envoyer' })).status, 503);
  await fetch(srv.url + '/api/telecommande/vivant', { method: 'POST' });
  assert.equal((await send({ c: 'envoyer' })).status, 200);
  await p.close(); await r.close();
});

test('un 9e téléphone prend la place du plus ancien ; port principal occupé : pas de télécommande fantôme', async () => {
  const all = []; for (let i = 0; i < 9; i++) { const x = await phone('/api/etat'); assert.equal(x.status, 200); all.push(reader(x)); }
  assert.equal((await (await fetch(srv.url + '/api/telecommande')).json()).phones, 8);
  await Promise.all(all.map(x => x.close()));
  await assert.rejects(startServer({ ...opts, port: srv.port, remote: { host: '127.0.0.1', port: info.port } }));
  assert.equal((await phone('/api/mini/zzz')).status, 404, 'la vraie répond toujours');
});

test('changer le code ou éteindre : les téléphones sont coupés', async () => {
  const old = info.key, p = await phone('/api/etat');
  await set({ nouveauCode: true }); assert.notEqual(info.key, old);
  await assert.rejects(p.text());
  assert.equal((await fetch(lan + '/api/etat', { headers: { 'X-Cle': old } })).status, 401);
  const was = lan; await set({ on: false }); await assert.rejects(fetch(was + '/'));
});

test('ordres : seule la liste prévue passe', () => {
  for (const o of [null, 'x', {}, { c: 'effacer' }, { c: 'clip', id: '../x', a: 'sortie' }, { c: 'clip', id: 'a', a: 'bascule' }, { c: 'colonne', scene: 's', n: 99, a: 'sortie' }, { c: 'suivant' }, { c: 'noir', on: 1 }, { c: 'stop' }, { c: 'telephones', n: 3 }, { c: 'remplacee' }]) assert.equal(cleanOrder(o), null, JSON.stringify(o));
  assert.deepEqual(cleanOrder({ c: 'suivant', de: -1, x: 2 }), { c: 'suivant', de: -1 });
});

test('adresses : le Wi-Fi de la salle avant les cartes virtuelles', () => {
  const a = addresses({ lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }], 'vEthernet (WSL)': [{ family: 'IPv4', address: '172.20.0.1' }], utun3: [{ family: 'IPv4', address: '100.80.1.2' }], 'Wi-Fi': [{ family: 'IPv6', address: 'fe80::1' }, { family: 'IPv4', address: '192.168.1.20' }], Ethernet: [{ family: 'IPv4', address: '169.254.3.3' }] });
  assert.equal(a[0].ip, '192.168.1.20'); assert.equal(a.length, 3);
});

test('QR code : taille selon la longueur, texte trop long refusé', () => {
  assert.equal(qr('HELLO').length, 21); assert.equal(qr('http://192.168.100.123:4420/#ABCDEFGH').length, 29);
  assert.throws(() => qr('x'.repeat(107)));
});
