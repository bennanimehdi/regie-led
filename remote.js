/* Régie LED — télécommande Wi-Fi (téléphone, tablette).
 * Le serveur principal (serve.js) reste fermé au réseau. Celui-ci est SÉPARÉ, éteint tant qu'on ne l'active pas, et ne sait faire que :
 * donner la page de la télécommande, l'état affiché sur ses boutons, leurs miniatures, et recevoir une courte liste d'ordres.
 * Ni médias, ni show, ni fichiers. Tout (sauf la page vide) demande le code d'accès.
 *
 *   téléphone ⇄ (Wi-Fi, code) ⇄ ce module ⇄ (127.0.0.1) ⇄ régie (js/remotehost.js), qui seule décide et agit. */
import { writeSafe } from './fichiers.js';
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const PORT = 4420, PORTS = 10, MAX_PHONES = 8, TOO_OLD = 3000, MUTE = 4000, BAD_MAX = 10;
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';                       // sans 0/O ni 1/I : lisible à voix haute (32 signes : tirage sans biais)
const ID = /^[\w-]{1,60}$/;
const PAGES = { '/': ['telecommande.html', 'text/html; charset=utf-8'], '/telecommande.js': ['js/telecommande.js', 'text/javascript; charset=utf-8'], '/telecommande.css': ['css/telecommande.css', 'text/css; charset=utf-8'], '/logo.png': ['logo.png', 'image/png'] };
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/;
const newKey = () => [...crypto.randomBytes(8)].map(b => LETTERS[b % 32]).join('');

/** Ordre reçu d'un téléphone → ordre propre, ou null s'il n'est pas dans la liste. */
export function cleanOrder(o) {
  if (!o || typeof o !== 'object') return null;
  const id = v => (typeof v === 'string' && ID.test(v) ? v : null);
  if (o.c === 'clip') return id(o.id) && ['prep', 'sortie', 'eteindre', 'retirer'].includes(o.a) ? { c: 'clip', id: o.id, a: o.a } : null;
  if (o.c === 'zone') return id(o.id) && id(o.zone) ? { c: 'zone', id: o.id, zone: o.zone } : null;
  if (o.c === 'colonne') return id(o.scene) && Number.isInteger(o.n) && o.n >= 0 && o.n < 32 && ['prep', 'sortie'].includes(o.a) ? { c: 'colonne', scene: o.scene, n: o.n, a: o.a } : null;
  if (o.c === 'suivant' || o.c === 'precedent') return Number.isInteger(o.de) ? { c: o.c, de: o.de } : null;
  if (o.c === 'noir') return typeof o.on === 'boolean' ? { c: 'noir', on: o.on } : null;
  if (o.c === 'stop') return ['prep', 'sortie'].includes(o.a) ? { c: 'stop', a: o.a } : null;
  return ['envoyer', 'probleme'].includes(o.c) ? { c: o.c } : null;
}

/** Adresses de cet ordinateur joignables en Wi-Fi ou par câble, les plus probables d'abord (cartes virtuelles et VPN à la fin). */
export function addresses(ifs = os.networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(ifs)) for (const a of list || []) {
    if (a.internal || (a.family !== 'IPv4' && a.family !== 4) || a.address.startsWith('169.254.')) continue;
    const home = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address), odd = /vethernet|virtual|vmware|vbox|docker|bridge|utun|tun|tap|wsl|hyper-v|zerotier|tailscale|loopback/i.test(name);
    out.push({ ip: a.address, name, rank: (home ? 0 : 2) + (odd ? 4 : 0) + (a.address.startsWith('192.168.') ? 0 : 0.5) });
  }
  return out.sort((a, b) => a.rank - b.rank).map(({ ip, name }) => ({ ip, name }));
}

export function createRemote({ root, dataDir, host = '0.0.0.0', port = PORT }) {
  const CONF = path.join(dataDir, 'telecommande.json');
  let conf = { on: false, key: '' };
  try { const c = JSON.parse(fs.readFileSync(CONF, 'utf8')); conf = { on: c.on === true, key: /^[A-Z2-9]{8}$/.test(c.key) ? c.key : '' }; } catch { /* jamais activée */ }
  let lan = null, lanPort = 0, error = '', regie = null, state = '', busy = Promise.resolve();
  const images = new Map([['sortie', null], ['prep', null]]), waiting = new Set(); let imgN = 0, looking = 0, showing = false;      // mini écran : dernière image de chaque vue
  const phones = new Set(), thumbs = new Map(), bad = new Map();           // thumbs : clip → { v, buf } ; bad : adresse → { n, t }

  const save = () => writeSafe(CONF, JSON.stringify(conf), { mode: 0o600 });
  const end = (res, code, body = {}) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  let pulse = 0;                                                           // dernier signe de vie de la régie : connectée mais figée = elle ne répond pas
  const alive = () => !!regie && Date.now() - pulse < MUTE;
  const line = () => `{"now":${Date.now()},"regie":${alive()}${regie && state ? `,"etat":${state}` : ''}}\n`;
  const tell = (res, txt) => { if (res.writableLength > 2e6) res.destroy(); else res.write(txt); };       // téléphone trop lent : il se reconnectera
  const all = txt => { for (const p of phones) tell(p, txt); };
  const order = o => { if (!regie) return false; regie.write(`data: ${JSON.stringify(o)}\n\n`); return true; };
  const count = () => order({ c: 'telephones', n: phones.size });
  const info = () => ({ on: conf.on, key: conf.key, port: lanPort, error, phones: phones.size, adresses: addresses() });
  const read = (req, max) => new Promise((ok, ko) => {
    const parts = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > max) { ko(new Error('trop gros')); req.destroy(); } else parts.push(c); });
    req.on('end', () => ok(Buffer.concat(parts))); req.on('error', ko);
  });

  /** La régie ne fabrique des images que si un téléphone les regarde (demande de moins de 4 s). */
  function look(on) { if (on) looking = Date.now(); const want = Date.now() - looking < 4000; if (want !== showing) { showing = want; order({ c: 'images', on: want }); } }
  /** Dernière image, ou attente de la suivante (2 s au plus). C'est le téléphone qui donne le rythme : Wi-Fi lent = moins d'images, pas de retard. */
  function sendImage(res, v, n) {
    look(true);
    const give = () => {
      const i = images.get(v); if (!i || i.n === n || Date.now() - i.t > 3000) return false;
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'X-N': String(i.n) }); res.end(i.buf); return true;
    };
    if (give()) return;
    const w = { v, try: () => { if (give()) done(); } }, tm = setTimeout(() => { done(); res.writeHead(204).end(); }, 2000);
    const done = () => { clearTimeout(tm); waiting.delete(w); };
    waiting.add(w); res.on('close', done);
  }

  /** Code d'accès exact ? Après 10 erreurs, l'adresse attend une minute. */
  function allowed(req, res) {
    const ip = req.socket.remoteAddress || '', b = bad.get(ip), now = Date.now();
    if (b && now - b.t > 60000) bad.delete(ip);
    else if (b?.n >= BAD_MAX) { end(res, 429, { error: 'Trop d\'essais : attends une minute.' }); return false; }
    if (!req.headers['x-cle']) { end(res, 401, { error: 'Code demandé' }); return false; }      // aucun code : première visite, ce n'est pas un essai raté
    const got = crypto.createHash('sha256').update(String(req.headers['x-cle'] || '')).digest(), want = crypto.createHash('sha256').update(conf.key).digest();
    if (conf.key && crypto.timingSafeEqual(got, want)) { bad.delete(ip); return true; }
    if (bad.size > 500) bad.clear();
    bad.set(ip, { n: (bad.get(ip)?.n || 0) + 1, t: now });
    end(res, 401, { error: 'Code refusé' }); return false;
  }
  async function onPhone(req, res) {
    try {
      const url = new URL(req.url, 'http://x'), p = url.pathname;
      res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Referrer-Policy', 'no-referrer');
      if (req.method === 'GET' && Object.hasOwn(PAGES, p)) {
        const [file, type] = PAGES[p], buf = await fsp.readFile(path.join(root, file));
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'" });
        return res.end(buf);
      }
      if (!p.startsWith('/api/')) return end(res, 404, { error: 'Introuvable' });
      if (!allowed(req, res)) return;
      if (req.method === 'GET' && p === '/api/etat') {
        while (phones.size >= MAX_PHONES) { const old = [...phones].find(x => x.writableLength > 0) || [...phones][0]; phones.delete(old); old.destroy(); }      // souvent un téléphone parti sans prévenir
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
        req.socket.setNoDelay(true);
        phones.add(res); res.write(line()); count();
        res.on('close', () => { if (phones.delete(res)) count(); });
        return;
      }
      if (req.method === 'GET' && (p === '/api/image/sortie' || p === '/api/image/prep')) return sendImage(res, p.slice(11), +url.searchParams.get('n'));
      if (req.method === 'GET' && p.startsWith('/api/mini/')) {
        const t = thumbs.get(p.slice(10));
        if (!t) return end(res, 404, { error: 'Introuvable' });
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' }); return res.end(t.buf);
      }
      if (req.method === 'POST' && p === '/api/ordre') {
        let o; try { o = JSON.parse((await read(req, 2000)).toString('utf8')); } catch { return end(res, 400, { error: 'Ordre illisible' }); }
        const clean = cleanOrder(o);
        if (!clean) return end(res, 400, { error: 'Ordre inconnu' });
        // `t` = heure de l'ordinateur estimée par le téléphone. Wi-Fi coupé puis revenu : un vieil ordre ne doit pas surprendre la salle.
        if (!Number.isFinite(o.t) || Math.abs(Date.now() - o.t) > TOO_OLD) return end(res, 409, { error: 'Arrivé trop tard : annulé. Appuie encore.' });
        return alive() && order({ ...clean, at: Date.now() }) ? end(res, 200, { ok: true }) : end(res, 503, { error: 'La régie ne répond pas.' });
      }
      return end(res, 404, { error: 'Introuvable' });
    } catch { if (!res.headersSent) end(res, 500, { error: 'Erreur' }); else res.destroy(); }
  }

  async function open() {
    if (lan) return;
    error = '';
    for (let i = 0; i < PORTS; i++) {
      const s = http.createServer(onPhone); s.headersTimeout = 10000; s.maxConnections = 60;
      try {
        await new Promise((ok, ko) => { s.once('error', ko); s.listen(port && i < PORTS - 1 ? port + i : 0, host, ok); });      // dernier essai : n'importe quel accès libre
        s.on('error', () => {}); lan = s; lanPort = s.address().port; error = ''; return;
      } catch (e) { error = e.code === 'EADDRINUSE' ? 'Aucun accès libre sur cet ordinateur.' : `Accès impossible (${e.code || e.message}).`; if (e.code !== 'EADDRINUSE' && e.code !== 'EACCES') return; }      // EACCES : plage réservée par Windows (Hyper-V, WSL)
    }
  }
  async function shut() {
    const s = lan; lan = null; lanPort = 0;
    for (const p of [...phones]) p.destroy();
    phones.clear(); bad.clear();
    if (s) await new Promise(ok => { s.close(ok); s.closeAllConnections(); });
  }
  const beat = setInterval(() => { all(line0()); regie?.write(': vivant\n\n'); look(); }, 2000); beat.unref();
  const line0 = () => `{"now":${Date.now()},"regie":${alive()}}\n`;       // battement : le téléphone sait que la liaison tient
  return {
    /** À appeler quand le serveur principal est ouvert. */
    start() { if (conf.on && conf.key) busy = busy.then(open); },
    /** Routes réservées à la régie, sur le serveur principal (127.0.0.1). Renvoie false si l'adresse n'est pas la nôtre. */
    async local(req, res, url) {
      if (!url.pathname.startsWith('/api/telecommande')) return false;
      const origin = req.headers.origin, p = url.pathname.slice(17), q = url.searchParams;
      if (!/^(localhost|127\.0\.0\.1):\d+$/.test(req.headers.host || '') || (origin && !LOCAL.test(origin))) return end(res, 403, { error: 'Origine refusée' }), true;
      if (p === '/ordres' && req.method === 'GET') {                       // la régie écoute ici ; ouverte par 127.0.0.1 pour ne pas prendre une des 6 connexions des vidéos
        if (!origin && req.headers['sec-fetch-site'] !== 'same-origin') return end(res, 403, { error: 'Origine refusée' }), true;
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', ...(origin ? { 'Access-Control-Allow-Origin': origin } : {}) });
        const old = regie; regie = res; state = ''; pulse = Date.now(); old?.end('data: {"c":"remplacee"}\n\n');   // une seule régie commande : la dernière ouverte
        res.write(`data: ${JSON.stringify({ c: 'telephones', n: phones.size })}\n\n`); if (showing) order({ c: 'images', on: true }); all(line0());
        res.on('close', () => { if (regie === res) { regie = null; state = ''; all(line0()); } });
        return true;
      }
      if (p === '' && req.method === 'GET') { await busy; return end(res, 200, info()), true; }
      if (req.method !== 'POST') return end(res, 405, { error: 'Méthode non autorisée' }), true;
      if (p === '') {
        const b = JSON.parse((await read(req, 2000)).toString('utf8') || '{}');
        busy = busy.then(async () => {
          if (b.nouveauCode || !conf.key) { conf.key = newKey(); for (const x of [...phones]) x.destroy(); }
          if (typeof b.on === 'boolean') conf.on = b.on;
          await (conf.on ? open() : shut()); await save();
        }).catch(e => { error = String(e.message || e); });
        await busy; return end(res, 200, info()), true;
      }
      pulse = Date.now();
      if (p === '/vivant') return end(res, 200, { ok: true }), true;
      if (p === '/etat') { state = JSON.stringify(JSON.parse((await read(req, 3e6)).toString('utf8'))); all(line()); return end(res, 200, { ok: true }), true; }
      if (p === '/image' && images.has(q.get('v'))) {
        const v = q.get('v'); images.set(v, { n: ++imgN, t: Date.now(), buf: await read(req, 300000) });
        for (const w of [...waiting]) if (w.v === v) w.try();
        return end(res, 200, { ok: true }), true;
      }
      if (p === '/mini' && ID.test(q.get('id') || '')) {
        if (thumbs.size > 600) thumbs.clear();
        thumbs.set(q.get('id'), { buf: await read(req, 400000) }); return end(res, 200, { ok: true }), true;
      }
      return end(res, 404, { error: 'Introuvable' }), true;
    },
    async stop() { clearInterval(beat); await busy; regie?.end(); regie = null; await shut(); },
  };
}
