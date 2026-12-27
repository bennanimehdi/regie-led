/* Régie LED — petit serveur local sans dépendance.
 *   node serve.js [port]   →   http://localhost:4400
 * Il sert l'interface, les médias du dossier media/ (avec lecture partielle pour les vidéos)
 * et enregistre le show dans data/show.json. Écoute uniquement sur cet ordinateur (127.0.0.1).
 * Utilisable aussi comme module : `startServer({ root, dataDir, mediaDir, toolsDir, port })` (c'est ce que fait l'application de bureau). */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { createOptimiser } from './optimise.js';
import { writeSafe, createQueue, replaceDir, renameSafe } from './fichiers.js';
import { createDiagnostic, PB_ID, PB_FILE } from './diagnostic.js';
import { createRemote } from './remote.js';
import { bytes, planOf } from './morceaux.js';

/** Tables « nom de fichier → fiche » : refaites (sans prototype) plutôt que modifiées par un nom venu de l'extérieur. */
const table = entries => Object.assign(Object.create(null), Object.fromEntries(entries));
const without = (t, name) => table(Object.entries(t).filter(([k]) => k !== name));
const put = (t, name, v) => table([...Object.entries(t).filter(([k]) => k !== name), [name, v]]);
/** La fiche suit le fichier renommé. */
const moved = (t, from, to) => (Object.hasOwn(t, from) ? put(without(t, from), to, t[from]) : t);
/** L'ancien nom, et tous ceux qui y menaient, mènent au nouveau ; le nouveau ne mène plus nulle part. */
const redirect = (t, from, to) => without(put(table(Object.entries(t).map(([k, v]) => [k, v === from ? to : v])), from, to), to);
const DEFAULT_ROOT = path.dirname(fileURLToPath(import.meta.url));


const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.avif': 'image/avif',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.ico': 'image/x-icon',
};
const VIDEO = new Set(['.mp4', '.m4v', '.mov', '.webm']);
const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.avif']);
const STATIC = new Set(['index.html', 'output.html', 'logo.png']);   // + dossiers js/ et css/
// Documents convertis en images (une par page) : PDF directement, Office en pilotant l'application installée (macOS).
const DOCS = { '.pdf': 'pdf', '.pptx': 'powerpoint', '.ppt': 'powerpoint', '.ppsx': 'powerpoint', '.pps': 'powerpoint',
  '.docx': 'word', '.doc': 'word', '.xlsx': 'excel', '.xls': 'excel' };
const APP_NAME = { powerpoint: 'PowerPoint', word: 'Word', excel: 'Excel' };
const docId = raw => { const n = String(raw || ''); return n && n === path.basename(n) && !n.startsWith('.') && !/[\u0000-\u001f\\/]/.test(n) ? n : null; };
const PPT_EXT = new Set(['.pptx', '.ppt', '.ppsx', '.pps']);

const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};

/** Erreur d'écriture sur le disque, expliquée. Sous Windows, « ENOENT » ou « EPERM » dans Documents vient presque toujours de la
 *  « Protection contre les ransomwares » (accès contrôlé aux dossiers) qui bloque les applications inconnues. */
function fsMessage(e, dir) {
  const code = e?.code || '';
  if (process.platform === 'win32' && /ENOENT|EPERM|EACCES/.test(code)) return `Windows empêche la régie d'écrire dans « ${dir} ». Ouvre Sécurité Windows → Protection contre les virus et menaces → Protection contre les ransomwares → « Autoriser une application » et ajoute Régie LED (ou désactive l'accès contrôlé aux dossiers), puis relance la régie. (${code})`;
  if (/ENOSPC|EDQUOT/.test(code)) return 'Le disque est plein : libère de la place puis réessaie.';
  if (/EACCES|EPERM/.test(code)) return `Écriture refusée dans « ${dir} » : vérifie les autorisations de ce dossier. (${code})`;
  return String(e?.message || e);
}

/** Coupe un nom sans casser un emoji en deux : la moitié restante faisait échouer toute adresse construite avec lui, et la régie ne s'ouvrait plus. */
const cutName = (s, n) => [...String(s).toWellFormed()].slice(0, n).join('').trim();

/** Nom de fichier sûr : jamais de chemin, jamais de fichier caché. */
function safeName(raw) {
  const n = path.basename(String(raw || '').normalize('NFC')).replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_').trim();
  if (!n || n.startsWith('.')) return null;
  const ext = path.extname(n).toLowerCase();
  if (!VIDEO.has(ext) && !IMAGE.has(ext)) return null;
  return n;
}


/** Sert un fichier, avec prise en charge de Range (indispensable pour lire/chercher dans une vidéo). */
const RANGE_CHUNK = process.env.REGIE_LED_RANGE_CHUNK != null ? (+process.env.REGIE_LED_RANGE_CHUNK || Infinity) : 4 * 1024 * 1024;   // 0 = sans découpage (essais)
async function serveFile(req, res, file, cache) {
  let st;
  try { st = await fsp.stat(file); } catch { return send(res, 404, 'Introuvable', 'text/plain; charset=utf-8'); }
  if (!st.isFile()) return send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  // Images et pages : redemandées à chaque fois, mais renvoyées seulement si elles ont changé (un PDF corrigé restait affiché dans son ancienne version).
  const still = cache && /^image\//.test(type), tag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
  const head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': still ? 'no-cache' : cache ? 'max-age=3600' : 'no-store', ...(still ? { ETag: tag } : {}) };
  if (still && req.headers['if-none-match'] === tag) { res.writeHead(304, head); return res.end(); }
  // Vidéo « en morceaux » : envoyée avec le sommaire qui lui manque (morceaux.js). Le fichier, lui, ne change pas.
  const plan = /^video\/(mp4|quicktime)$/.test(type) ? await planOf(file, st) : null, size = plan ? plan.size : st.size;
  const from = (start, end) => (plan ? Readable.from(bytes(file, plan, start, end), { objectMode: false }) : size ? fs.createReadStream(file, { start, end }) : Readable.from([]));
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? +m[1] : Math.max(0, size - +m[2]);
    let end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    // Vidéo / son demandés « jusqu'à la fin » : on répond par morceaux de 4 Mo. Sinon la réponse durait toute la lecture (le
    // lecteur lit au rythme de la vidéo) et gardait une des 6 connexions que Chromium ouvre vers le serveur : avec 6 vidéos en
    // cours (sortie + aperçus de la régie), la vidéo suivante du mur attendait sa place plus de 12 s (saccades de 3 à 6 s).
    // Le lecteur demande simplement le morceau suivant ; chaque requête rend sa connexion en quelques millisecondes.
    if (m[1] && !m[2] && /^(video|audio)\//.test(type)) end = Math.min(end, start + RANGE_CHUNK - 1);
    if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return streamTo(from(start, end), res);
  }
  res.writeHead(200, { ...head, 'Content-Length': size });
  if (req.method === 'HEAD') return res.end();
  return streamTo(from(0, size - 1), res);
}
/** Envoie un fichier et le referme dans TOUS les cas. Avec .pipe(), un fichier dont la lecture était interrompue par le lecteur
 *  vidéo (il interrompt ses requêtes sans cesse : recherche, boucle) restait ouvert ; au bout de quelques minutes de vidéos en
 *  boucle, Windows refusait d'en ouvrir d'autres (« EMFILE: too many open files ») : vignettes noires, show non enregistré. */
function streamTo(rs, res) {
  return pipeline(rs, res).catch(() => { rs.destroy(); res.destroy(); });
}
/** Reçoit le corps d'une requête dans un fichier ; si l'envoi est interrompu, le fichier est refermé (pas de fuite). */
async function receiveTo(req, file) {
  try { await pipeline(req, fs.createWriteStream(file)); }
  catch (e) { throw /^(ENOSPC|EDQUOT|EPERM|EACCES|EBUSY|EIO|EMFILE|ENOENT)$/.test(e.code || '') || !(req.aborted || e.code === 'ERR_STREAM_PREMATURE_CLOSE') ? e : new Error('envoi interrompu'); }      // disque plein : la requête est coupée PAR l'erreur, ce n'est pas elle la cause
}

function readBody(req, limit = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > limit) { reject(new Error('trop gros')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
    req.on('close', () => { if (!req.complete) reject(new Error('envoi interrompu')); });      // sans cela, un envoi coupé bloquait les enregistrements suivants
  });
}

function run(cmd, args, timeout, env) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024, ...(env ? { env: { ...process.env, ...env } } : {}) }, (err, stdout, stderr) => {
      if (err) { err.stderr = String(stderr || ''); reject(err); } else resolve(String(stdout).trim());
    });
  });
}


function presName(raw) {
  const n = path.basename(String(raw || '').normalize('NFC')).replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_').trim();
  return n && !n.startsWith('.') && PPT_EXT.has(path.extname(n).toLowerCase()) ? n : null;
}

/**
 * Démarre le serveur et renvoie `{ server, port, url, close }` une fois à l'écoute.
 *   root     — dossier des fichiers de l'interface (index.html, js/, css/…)      : ce dossier
 *   dataDir  — show, sauvegardes, documents, PowerPoint                            : root/data
 *   mediaDir — médiathèque                                                        : root/media
 *   toolsDir — scripts de conversion (osascript)                                  : root/tools
 *   ffmpeg   — convertisseur vidéo (copies allégées) : sinon REGIE_LED_FFMPEG, sinon ffmpeg-static (développement)
 *   port     — 0 = port libre choisi par le système                               : 4400
 */
export function startServer(opts = {}) {
  const root = opts.root || DEFAULT_ROOT;
  const MEDIA = opts.mediaDir || path.join(root, 'media');
  const DATA = opts.dataDir || path.join(root, 'data');
  const TOOLS = opts.toolsDir || path.join(root, 'tools');
  const SHOW = path.join(DATA, 'show.json');
  const BACKUPS = path.join(DATA, 'backups');                 // historique du show : une copie par minute d'enregistrement, 60 au plus
  const DOCD = path.join(DATA, 'documents');             // documents à pages (PDF, Word, Excel, PowerPoint en images) : un dossier par document
  const PRES = path.join(DATA, 'presentations');          // PowerPoint joués « en direct » (fenêtre capturée par la régie)
  // Dossier de travail dans /private/tmp : c'est le seul endroit où Word (application « bac à sable ») accepte d'écrire son PDF.
  const WORK = process.platform === 'darwin' ? '/private/tmp/regie-led-conversion' : path.join(DATA, 'conversion');
  let converting = false;
  const remote = createRemote({ root, dataDir: DATA, ...opts.remote });      // télécommande Wi-Fi : serveur à part, éteint par défaut
  const diag = {}, problems = createDiagnostic({ dataDir: DATA, mediaDir: MEDIA, logFile: opts.logFile });
  fs.mkdirSync(MEDIA, { recursive: true });
  fs.mkdirSync(BACKUPS, { recursive: true });

  const showTurn = createQueue(), mediaTurn = createQueue(), docTurn = createQueue();
  const readable = buf => { try { const v = JSON.parse(buf.toString('utf8')); return v === null || typeof v === 'object'; } catch { return false; } };
  let abimeKept = false, showOk = null;                                           // null : pas encore vérifié depuis le démarrage ; ensuite, ce que nous avons écrit est bon
  /** true, false (abîmé), ou null : pas lisible en ce moment (tenu par un autre programme), donc pas jugé. */
  const showValid = async () => {
    for (let i = 0; showOk === null && i < 4; i++) {
      try { showOk = readable(await fsp.readFile(SHOW)); } catch (e) { if (e.code === 'ENOENT') return null; await new Promise(r => setTimeout(r, 80)); }
    }
    return showOk;
  };
  /** Dernière sauvegarde qui se relit : l'enregistrement précédent, sinon la plus récente des copies datées. */
  async function lastGoodShow() {
    const dated = (await fsp.readdir(BACKUPS).catch(() => [])).filter(f => /^show-.*\.json$/.test(f)).sort().reverse();
    for (const f of [SHOW + '.bak', ...dated.map(x => path.join(BACKUPS, x))]) { const buf = await fsp.readFile(f).catch(() => null); if (buf?.length > 4 && readable(buf)) return { name: path.basename(f), buf }; }
    return null;
  }
  /** Le show tel que la régie le lirait (sauvegarde comprise). sure = false : il existe mais rien n'est lisible, on ne sait donc pas de quels fichiers il se sert. */
  async function currentShow() {
    let buf = null, missing = false; try { buf = await showTurn(() => fsp.readFile(SHOW)); } catch (e) { missing = e.code === 'ENOENT'; if (!missing) return { show: null, sure: false }; }
    const isShow = b => { const v = JSON.parse(b.toString('utf8')); return !!v && (Array.isArray(v.layers) || Array.isArray(v.scenes)); };      // « null » se lit, mais ne dit pas quels fichiers servent
    if (buf && readable(buf) && isShow(buf)) return { show: JSON.parse(buf.toString('utf8')), sure: true };
    const last = await lastGoodShow(); return last && isShow(last.buf) ? { show: JSON.parse(last.buf.toString('utf8')), sure: true } : { show: null, sure: missing };
  }
  /** Copie gardée à part, hors de la rotation des copies par minute : show remplacé par un autre, copie de la régie écartée à l'ouverture. Les 60 dernières. */
  async function keepCopy(body, why) {
    const d = new Date(), z = (n, k = 2) => String(n).padStart(k, '0'), name = `${why}-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}-${z(d.getMilliseconds(), 3)}.json`;
    await fsp.mkdir(BACKUPS, { recursive: true }); await writeSafe(path.join(BACKUPS, name), body);
    const old = (await fsp.readdir(BACKUPS)).filter(n => /^(remplace|ecarte)-.*\.json$/.test(n)).sort((a, b) => a.slice(a.indexOf('-')).localeCompare(b.slice(b.indexOf('-')))).slice(0, -60);
    for (const n of old) await fsp.rm(path.join(BACKUPS, n), { force: true });
    return name;
  }
  /** Garde une copie datée du show avant de l'écraser (au plus une par minute), et ne conserve que les 60 dernières. */
  async function backupShow() {
    try {
      if (!fs.existsSync(SHOW)) return;
      const d = new Date(), stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
      const dest = path.join(BACKUPS, `show-${stamp}.json`);
      if (fs.existsSync(dest)) return;                         // déjà une copie pour cette minute
      await fsp.copyFile(SHOW, dest);
      const old = (await fsp.readdir(BACKUPS)).filter(n => /^show-\d{8}-\d{4}\.json$/.test(n)).sort().slice(0, -60);
      for (const n of old) await fsp.rm(path.join(BACKUPS, n), { force: true });
    } catch { /* la sauvegarde ne doit jamais empêcher l'enregistrement */ }
  }

  /* ---------- espace disque : empreinte et dernière utilisation de chaque fichier, doublons, nettoyage ----------
   * data/fichiers.json : { media: {nom: {size, mtime, hash, lastUsed}}, docs: {id: lastUsed}, ppt: {nom: lastUsed},
   *   alias: {doublon supprimé: fichier gardé}, autoClean: jours (0 = jamais) }.
   * « Dernière utilisation » = le dernier enregistrement d'un show qui s'en sert : un show ouvert met à jour ses fichiers. */
  const INDEX = path.join(DATA, 'fichiers.json');
  let idx = { media: {}, docs: {}, ppt: {}, alias: {}, pptAlias: {}, autoClean: 0 };
  try { idx = { ...idx, ...JSON.parse(fs.readFileSync(INDEX, 'utf8')) }; } catch { /* premier lancement */ }
  let idxT = null;
  const saveIdx = () => { clearTimeout(idxT); idxT = setTimeout(() => flushIdx().catch(() => {}), 400); };
  const idxTurn = createQueue(), flushIdx = () => { clearTimeout(idxT); idxT = null; return idxTurn(() => writeSafe(INDEX, JSON.stringify(idx))); };
  const hashFile = file => new Promise((ok, ko) => { const h = crypto.createHash('sha256'), rs = fs.createReadStream(file); rs.on('data', c => h.update(c)).on('end', () => ok(h.digest('hex'))).on('error', e => { rs.destroy(); ko(e); }); });
  /** Range un PowerPoint reçu (`tmp`) sous son nom dans presentations/ et renvoie le nom retenu.
   *  - même contenu déjà présent : on garde celui-là (rien à remplacer, même s'il est ouvert dans PowerPoint) ;
   *  - sinon on remplace l'ancien. Sous Windows, le remplacement est refusé (EPERM / EBUSY) tant que le fichier est ouvert dans
   *    PowerPoint ou en cours de synchronisation par OneDrive : quelques essais, puis enregistrement sous « nom (2).pptx »… */
  async function placePres(tmp, name) {
    if (!fs.existsSync(path.join(PRES, name)) && realPpt(name) !== name && fs.existsSync(path.join(PRES, realPpt(name)))) {      // ancien nom d'un PowerPoint renommé : d'autres shows le citent, il n'est pas repris
      const ext = path.extname(name), base = name.slice(0, name.length - ext.length); let i = 2; const h = await hashFile(tmp), at = n => path.join(PRES, `${base} (${n})${ext}`);
      while (fs.existsSync(at(i)) && await hashFile(at(i)).catch(() => '') !== h) i++;      // déjà importé tel quel : le même, pas une copie de plus
      name = `${base} (${i})${ext}`;
    }
    const file = path.join(PRES, name);
    if (fs.existsSync(file)) {
      try { if (await hashFile(file) === await hashFile(tmp)) { await fsp.rm(tmp, { force: true }); return name; } } catch { /* illisible : on remplace */ }
    }
    for (let i = 0; i < 4; i++) {
      try { await fsp.rename(tmp, file); return name; }
      catch (e) { if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; await new Promise(r => setTimeout(r, 400)); }
    }
    const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
    for (let n = 2; n < 100; n++) {
      const alt = `${base} (${n})${ext}`;
      if (fs.existsSync(path.join(PRES, alt))) continue;
      await fsp.rename(tmp, path.join(PRES, alt));
      console.warn(`PowerPoint « ${name} » verrouillé (ouvert dans PowerPoint ou OneDrive) : nouvelle version enregistrée sous « ${alt} »`);
      return alt;
    }
    throw Object.assign(new Error(`« ${name} » est ouvert dans PowerPoint : ferme-le puis réimporte-le.`), { code: 409 });
  }
  async function mediaHash(name) {
    const file = path.join(MEDIA, name), st = await fsp.stat(file), e = idx.media[name];
    if (e?.hash && e.size === st.size && e.mtime === Math.round(st.mtimeMs)) return e.hash;
    const hash = await hashFile(file);
    idx.media[name] = { ...(e || {}), size: st.size, mtime: Math.round(st.mtimeMs), hash, lastUsed: e?.lastUsed || Date.now() };
    saveIdx(); return hash;
  }
  /* ---------- vidéos allégées (optimise.js) : copie H.264 à la taille du mur, l'original n'est jamais touché ---------- */
  let FFMPEG = opts.ffmpeg || process.env.REGIE_LED_FFMPEG || null;
  if (!FFMPEG) { try { FFMPEG = createRequire(import.meta.url)('ffmpeg-static'); } catch { FFMPEG = null; } }
  const opt = createOptimiser({ ffmpeg: FFMPEG, mediaDir: MEDIA, store: idx, save: saveIdx,
    log: (lvl, msg) => (lvl === 'warn' ? console.warn(msg) : console.log(msg)) });
  opt.setHasher(mediaHash);
  const isVideo = name => VIDEO.has(path.extname(name).toLowerCase());

  /** Un fichier au contenu identique (même taille puis même empreinte) est-il déjà dans media/ ? */
  async function findSame(size, hash) {
    for (const name of await fsp.readdir(MEDIA)) {
      if (name.startsWith('.') || !safeName(name)) continue;
      const st = await fsp.stat(path.join(MEDIA, name)).catch(() => null);
      if (st?.isFile() && st.size === size && await mediaHash(name) === hash) return name;
    }
    return null;
  }
  /** Nom sur le disque : le fichier lui-même s'il existe, sinon celui qui l'a remplacé (doublon supprimé, fichier renommé). */
  const realName = n => (!fs.existsSync(path.join(MEDIA, n)) && idx.alias[n]) || n;
  const realPpt = n => (n && !fs.existsSync(path.join(PRES, n)) && idx.pptAlias[n]) || n;      // PowerPoint renommé : les autres shows citent l'ancien nom
  /** Fichiers dont un show se sert : clips (src, diaporamas, documents, PowerPoint) et sa médiathèque (show.files). */
  function showRefs(sh) {
    const media = new Set(), docs = new Set(), ppt = new Set();
    const add = src => { const m = /^\/media\/(.+)$/.exec(String(src || '')); if (m) { try { const n = decodeURIComponent(m[1]); media.add(realName(n)); } catch { /* adresse abîmée */ } } };
    for (const c of Object.values(sh?.clips || {})) { add(c?.src); for (const it of c?.items || []) add(it?.src); if (c?.doc) docs.add(c.doc); if (c?.ppt) ppt.add(realPpt(c.ppt)); }
    for (const o of Array.isArray(sh?.outputs) ? sh.outputs : []) add(o?.idle?.src);                 // affiche de repos d'un écran retour
    for (const f of Array.isArray(sh?.files) ? sh.files : []) { if (f.startsWith('doc:')) docs.add(f.slice(4)); else if (f.startsWith('ppt:')) ppt.add(realPpt(f.slice(4))); else if (!f.startsWith('cam:')) media.add(realName(f)); }
    return { media, docs, ppt };
  }
  function touchRefs(sh) {
    const r = showRefs(sh), now = Date.now();
    for (const n of r.media) (idx.media[n] ||= {}).lastUsed = now;
    for (const d of r.docs) idx.docs[d] = now;
    for (const n of r.ppt) idx.ppt[n] = now;
    saveIdx();
  }
  const dirSize = async dir => { let n = 0; for (const f of await fsp.readdir(dir).catch(() => [])) { const st = await fsp.stat(path.join(dir, f)).catch(() => null); if (st?.isFile()) n += st.size; } return n; };
  /** Inventaire : chaque fichier avec sa taille, sa dernière utilisation et s'il sert au show en cours ; groupes de doublons. */
  async function storage() {
    const { show: cur, sure } = await currentShow(), r = showRefs(cur), now = Date.now(), media = [], docs = [], ppt = [], byHash = {};
    for (const name of await fsp.readdir(MEDIA).catch(() => [])) {
      if (name.startsWith('.') || !safeName(name)) continue;
      const st = await fsp.stat(path.join(MEDIA, name)).catch(() => null); if (!st?.isFile()) continue;
      const hash = await mediaHash(name), e = idx.media[name];
      if (!e.lastUsed) e.lastUsed = now;
      media.push({ name, size: st.size, lastUsed: e.lastUsed, used: r.media.has(name) });
      (byHash[hash] ||= []).push(name);
    }
    for (const d of await fsp.readdir(DOCD).catch(() => [])) {
      let meta = null; try { meta = JSON.parse(await fsp.readFile(path.join(DOCD, d, 'meta.json'), 'utf8')); } catch { continue; }
      if (!idx.docs[d]) idx.docs[d] = now;
      docs.push({ id: d, name: meta.name || d, size: await dirSize(path.join(DOCD, d)), lastUsed: idx.docs[d], used: r.docs.has(d) });
    }
    for (const name of await fsp.readdir(PRES).catch(() => [])) {
      if (!presName(name) || name.startsWith('~$')) continue;
      const st = await fsp.stat(path.join(PRES, name)).catch(() => null); if (!st?.isFile()) continue;
      if (!idx.ppt[name]) idx.ppt[name] = now;
      ppt.push({ name, size: st.size, lastUsed: idx.ppt[name], used: r.ppt.has(name) });
    }
    saveIdx();
    const dups = Object.values(byHash).filter(g => g.length > 1).map(g => {
      // on garde celui dont se sert le show, sinon le nom sans « (2) », sinon le plus court
      const keep = [...g].sort((a, b) => (r.media.has(b) - r.media.has(a)) || (/\(\d+\)\.[^.]+$/.test(a) - /\(\d+\)\.[^.]+$/.test(b)) || a.length - b.length || a.localeCompare(b))[0];
      return { keep, drop: g.filter(n => n !== keep), size: media.find(m => m.name === keep).size * (g.length - 1) };
    });
    return { media, docs, ppt, dups, sure, autoClean: idx.autoClean || 0 };
  }
  /** Supprime les doublons : un seul fichier gardé par contenu ; les noms supprimés restent valables (alias) pour tous les shows. */
  async function dedupe() {
    const st = await storage(), map = {}; let freed = 0;
    for (const g of st.dups) for (const n of g.drop) {
      idx.alias[n] = g.keep; for (const [k, v] of Object.entries(idx.alias)) if (v === n) idx.alias[k] = g.keep;
      delete idx.media[n]; map[n] = g.keep; freed += st.media.find(m => m.name === n)?.size || 0;
    }
    await flushIdx();                                          // redirections sur le disque AVANT de supprimer : une coupure entre les deux perdait des médias
    for (const n of Object.keys(map)) {                        // un fichier tenu par Windows n'empêche pas de supprimer les suivants
      opt.forget(n);
      try { await fsp.rm(path.join(MEDIA, n), { force: true, maxRetries: 5 }); } catch (e) { freed -= st.media.find(m => m.name === n)?.size || 0; console.warn(`Doublon « ${n} » pas supprimé : ${e.message}`); }
    }
    return { map, freed };
  }
  /** Fichiers inutilisés depuis `days` jours (et pas utilisés par le show en cours) → corbeille de l'ordinateur (récupérables). */
  async function cleanUnused(days, dry) {
    const st = await storage(), limit = Date.now() - days * 86400000, out = [];
    if (!st.sure) throw Object.assign(new Error('Le show enregistré est illisible : impossible de savoir quels fichiers il utilise. Aucun fichier n\'a été touché.'), { code: 409 });
    const old = x => !x.used && x.lastUsed < limit;
    for (const m of st.media.filter(old)) out.push({ kind: 'media', name: m.name, size: m.size, file: path.join(MEDIA, m.name) });
    for (const d of st.docs.filter(old)) out.push({ kind: 'doc', name: d.name, id: d.id, size: d.size, file: path.join(DOCD, d.id) });
    for (const x of st.ppt.filter(old)) out.push({ kind: 'ppt', name: x.name, size: x.size, file: path.join(PRES, x.name) });
    if (dry) return { files: out.map(({ file, ...f }) => f), freed: out.reduce((a, f) => a + f.size, 0) };
    const done = [];
    for (const f of out) {
      try {
        if (opts.trash) await opts.trash(f.file);
        else { const bin = path.join(DATA, 'corbeille'); await fsp.mkdir(bin, { recursive: true }); await fsp.rename(f.file, path.join(bin, Date.now() + '-' + path.basename(f.file))); }
        if (f.kind === 'media') { delete idx.media[f.name]; opt.forget(f.name); } else if (f.kind === 'doc') delete idx.docs[f.id]; else delete idx.ppt[f.name];
        done.push(f);
      } catch { /* fichier ouvert ailleurs : on le laisse */ }
    }
    saveIdx();
    return { files: done.map(({ file, ...f }) => f), freed: done.reduce((a, f) => a + f.size, 0) };
  }

  /** Fichier déjà dans media/ : son nom exact (copié à la main, il peut contenir des caractères que l'import remplace), sinon le nom d'import. */
  function storedName(raw) {
    const n = String(raw || '');
    if (n && !/[\\/\u0000]/.test(n) && !n.startsWith('.') && (VIDEO.has(path.extname(n).toLowerCase()) || IMAGE.has(path.extname(n).toLowerCase())) && fs.existsSync(path.join(MEDIA, n))) return n;
    return safeName(raw);
  }
  /** Restes d'imports interrompus (arrêt brutal) : effacés après un jour, jamais ceux en cours. */
  const OLD_DOC = 'ancien-document-';
  async function leftovers() {
    // Coupure pendant le remplacement d'un document : l'ancien, gardé de côté, reprend sa place si le nouveau n'y est pas.
    await docTurn(async () => {
      for (const f of (await fsp.readdir(DATA).catch(() => [])).filter(x => x.startsWith(OLD_DOC))) {
        const dir = path.join(DOCD, f.slice(OLD_DOC.length));
        await (fs.existsSync(dir) ? fsp.rm(path.join(DATA, f), { recursive: true, force: true }) : renameSafe(path.join(DATA, f), dir)).catch(() => {});
      }
    });
    const limit = Date.now() - 86400000;
    for (const [dir, re] of [[MEDIA, /^\.envoi-/], [DATA, /^(?:pages-.*|.*\.\d+-\d+\.tmp)$/], [PRES, /\.envoi$/], [path.dirname(WORK), new RegExp('^' + path.basename(WORK) + '(-|$)')]])
      for (const f of await fsp.readdir(dir).catch(() => [])) {
        if (!re.test(f)) continue;
        const st = await fsp.stat(path.join(dir, f)).catch(() => null);
        if (st && st.mtimeMs < limit) await fsp.rm(path.join(dir, f), { recursive: true, force: true }).catch(() => {});
      }
  }
  async function listMedia() {
    const out = [];
    for (const name of await fsp.readdir(MEDIA)) {
      const ext = path.extname(name).toLowerCase();
      const type = VIDEO.has(ext) ? 'video' : IMAGE.has(ext) ? 'image' : null;
      if (!type || name.startsWith('.')) continue;
      const st = await fsp.stat(path.join(MEDIA, name)).catch(() => null);      // lien cassé, fichier effacé à l'instant : lui seul manque, pas toute la liste
      if (st?.isFile() && !name.includes('\\')) out.push({ name, type, size: st.size, mtime: st.mtimeMs, url: '/media/' + encodeURIComponent(name) });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }));
  }

  /** Range les pages d'un document. Réimporter le même fichier le remplace ; un autre fichier de même nom de base (Programme.pdf puis
   *  Programme.docx) reçoit « Programme (2) » : il effaçait le premier. Tout est préparé à part, puis mis en place d'un coup. */
  /** Même document déjà importé ? Les fiches d'avant la bêta 27 n'ont pas `src` : renommées (plus d'extension), leur nom d'origine est perdu et le dossier fait foi. */
  const sameDoc = (meta, name) => { const n = String(meta.src || meta.name || '').normalize('NFC'); return n === name || (!meta.src && !DOCS[path.extname(n).toLowerCase()]); };
  const placeDoc = (from, pages, rawName) => docTurn(async () => {
    const name = String(rawName).normalize('NFC'), stem = cutName(path.basename(name, path.extname(name)).replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_').replace(/^[.\s]+/, ''), 60).replace(/[.\s]+$/, '') || 'Document';      // « ..pdf » visait le dossier de TOUS les documents et l'effaçait
    let id = stem;
    for (let k = 2; ; k++) {
      const meta = await fsp.readFile(path.join(DOCD, id, 'meta.json'), 'utf8').then(JSON.parse).catch(() => null);
      if (!meta || sameDoc(meta, name)) break;
      id = `${stem} (${k})`;
    }
    const tmp = path.join(DATA, 'pages-' + crypto.randomBytes(8).toString('hex')), dir = path.join(DOCD, id); if (path.dirname(dir) !== path.normalize(DOCD)) throw new Error('Nom de document invalide'); const meta = { id, name, src: name, pages: pages.length, at: Date.now() };
    try {
      await fsp.mkdir(tmp, { recursive: true });
      for (const [i, p] of pages.entries()) await fsp.rename(path.join(from, p), path.join(tmp, String(i + 1).padStart(3, '0') + '.jpg')).catch(async e => { if (e.code !== 'EXDEV') throw e; await fsp.copyFile(path.join(from, p), path.join(tmp, String(i + 1).padStart(3, '0') + '.jpg')); });
      await fsp.writeFile(path.join(tmp, 'meta.json'), JSON.stringify(meta));
      await fsp.mkdir(DOCD, { recursive: true });
      await replaceDir(tmp, dir, path.join(DATA, OLD_DOC + id));
    } catch (e) { await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); throw e; }
    return meta;
  });

  /** Document (PDF, PowerPoint, Word, Excel) → images JPEG dans media/, une par page. Renvoie la liste des fichiers créés. */
  async function importDoc(req, rawName, maxSide) {
    const ext = path.extname(String(rawName || '')).toLowerCase(), kind = DOCS[ext];
    if (!kind) throw Object.assign(new Error('Type de document non pris en charge (PDF, PowerPoint, Word, Excel).'), { code: 400 });
    if (process.platform !== 'darwin' && process.platform !== 'win32') throw Object.assign(new Error('La conversion de documents n\'est disponible que sur Mac et Windows.'), { code: 400 });
    if (converting) throw Object.assign(new Error('Une conversion est déjà en cours : attends qu\'elle se termine.'), { code: 409 });
    converting = true;
    // Un dossier de travail par import : partagé, celui d'un 2e import effaçait le PDF du premier avant sa lecture.
    const work = WORK + '-' + crypto.randomBytes(6).toString('hex'); let keep = false;      // keep : le PDF produit est encore à envoyer à la régie
    try {
      await fsp.mkdir(work, { recursive: true });
      const id = 'regie-import-' + Math.random().toString(36).slice(2, 8);     // nom unique : le script ne referme que ce document
      const src = path.join(work, id + ext);
      try { await receiveTo(req, src); } catch (e) { await fsp.rm(src, { force: true }).catch(() => {}); throw e; }
      let pdf = src;
      if (process.platform === 'win32' && kind === 'pdf') { keep = true; return { pdfFile: src, work }; }     // PDF : la régie le lit elle-même (pdf.js)
      if (process.platform === 'win32' && kind !== 'powerpoint') {          // Word / Excel : Office l'exporte en PDF, la régie le lit (pdf.js)
        pdf = path.join(work, id + '.pdf');
        const app = APP_NAME[kind];
        try { await runPs('office2pdf.ps1', [kind, src, pdf], 250000); }
        catch (e) {
          if (/80040154|introuvable|Class not registered/i.test(e.stderr)) throw new Error(`${app} est introuvable sur cet ordinateur : installe Microsoft ${app}, ou exporte le fichier en PDF puis importe le PDF.`);
          if (e.killed) throw new Error(`${app} n'a pas répondu à temps : une fenêtre y attend peut-être une réponse. Regarde dans ${app}, puis réessaie.`);
          throw new Error(`${app} n'a pas pu convertir ce fichier. Exporte-le en PDF depuis ${app}, puis importe le PDF. (${String(e.stderr || '').trim().split('\n').pop().slice(0, 160)})`);
        }
        const st = await fsp.stat(pdf).catch(() => null);
        if (!st || !st.size) throw new Error(`${app} n'a produit aucune page. Exporte le fichier en PDF, puis importe le PDF.`);
        keep = true; return { pdfFile: pdf, work };
      }
      if (process.platform === 'win32') {                                   // PowerPoint exporte lui-même chaque diapositive en JPEG
        try { await runPs('pptexport.ps1', [src, path.join(work, 'p-'), String(maxSide), '200', 'JPG'], 250000); }
        catch (e) {
          if (/80040154|introuvable|Class not registered/i.test(e.stderr)) throw new Error('PowerPoint est introuvable sur cet ordinateur : installe Microsoft PowerPoint, ou exporte le fichier en images.');
          if (e.killed) throw new Error('PowerPoint n\'a pas répondu à temps : une fenêtre y attend peut-être une réponse. Regarde dans PowerPoint, puis réessaie.');
          throw new Error('PowerPoint n\'a pas pu convertir ce fichier. (' + e.stderr.trim().split('\n').pop().slice(0, 160) + ')');
        }
      } else if (kind !== 'pdf') {
        pdf = path.join(work, id + '.pdf');
        try { await run('osascript', [path.join(TOOLS, 'office2pdf.applescript'), kind, src, pdf], 250000); }
        catch (e) {
          const app = APP_NAME[kind];
          if (/-1743|not authorized|pas autoris/i.test(e.stderr)) throw new Error(`macOS a bloqué le pilotage de ${app}. Ouvre Réglages Système → Confidentialité et sécurité → Automatisation, et autorise ${app} pour l'application qui a lancé la régie (Terminal).`);
          if (e.killed) throw new Error(`${app} n'a pas répondu à temps : une fenêtre y attend peut-être une réponse. Regarde dans ${app}, puis réessaie.`);
          if (/-600|-10810|n.est pas ouvert|introuvable/i.test(e.stderr)) throw new Error(`${app} est introuvable sur ce Mac. Exporte le fichier en PDF, puis importe le PDF.`);
          throw new Error(`${app} n'a pas pu convertir ce fichier. Exporte-le en PDF depuis ${app}, puis importe le PDF. (${e.stderr.trim().split('\n').pop().slice(0, 160)})`);
        }
        const st = await fsp.stat(pdf).catch(() => null);
        if (!st || !st.size) throw new Error(`${APP_NAME[kind]} n'a produit aucune page. Exporte le fichier en PDF, puis importe le PDF.`);
      }
      if (process.platform === 'darwin') {
        try { await run('osascript', ['-l', 'JavaScript', path.join(TOOLS, 'pdf2img.js'), pdf, path.join(work, 'p-'), String(maxSide), '200'], 180000); }
        catch (e) { throw new Error('Ce PDF n\'a pas pu être lu (fichier protégé ou abîmé ?).'); }
      }
      const pages = (await fsp.readdir(work)).filter(n => /^p-\d+\.jpg$/.test(n)).sort();
      if (!pages.length) throw new Error('Aucune page trouvée dans ce document.');
      return await placeDoc(work, pages, rawName);         // le document reste entier : data/documents/<nom>/001.jpg, 002.jpg… (pas dans la médiathèque)
    } finally {
      converting = false;
      if (!keep) fsp.rm(work, { recursive: true, force: true }).catch(() => {});
    }
  }

  /* Pages d'un document rendues par la régie elle-même (pdf.js) : envoyées une par une, puis rangées comme un document converti. */
  const pageTok = t => (/^[a-z0-9]{6,24}$/.test(String(t || '')) ? String(t) : null);
  async function saveDocPage(req, tok, i) {
    const dir = path.join(DATA, 'pages-' + tok);
    await fsp.mkdir(dir, { recursive: true });
    const buf = await readBody(req, 25 * 1024 * 1024);
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) throw Object.assign(new Error('Page illisible (JPEG attendu).'), { code: 400 });
    await fsp.writeFile(path.join(dir, 'p-' + String(i).padStart(3, '0') + '.jpg'), buf);
  }
  async function finishDocPages(tok, rawName) {
    const tmp = path.join(DATA, 'pages-' + tok);
    const pages = (await fsp.readdir(tmp).catch(() => [])).filter(n => /^p-\d+\.jpg$/.test(n)).sort();
    if (!pages.length) throw Object.assign(new Error('Aucune page reçue.'), { code: 400 });
    try { return await placeDoc(tmp, pages, rawName); } finally { await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
  }

  /** Pilote le diaporama PowerPoint en direct. Renvoie {pos, total, cropT, cropB} : position + rognage de la fenêtre capturée.
   *  Mac : tools/pptlive.applescript (osascript). Windows : tools/pptlive.ps1 (PowerShell + automation COM). */
  /** Rapport largeur / hauteur des diapositives d'un .pptx / .ppsx, lu dans ppt/presentation.xml (<p:sldSz cx cy>) sans ouvrir
   *  PowerPoint (un .pptx est une archive zip). 0 si illisible (ancien .ppt, fichier abîmé). */
  async function slideRatio(file) {
    let fh;
    try {
      fh = await fsp.open(file, 'r');
      const { size } = await fh.stat(), tailLen = Math.min(size, 65557), tail = Buffer.alloc(tailLen);
      await fh.read(tail, 0, tailLen, size - tailLen);
      const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));             // fin du répertoire central du zip
      if (eocd < 0) return 0;
      const cdSize = tail.readUInt32LE(eocd + 12), cdOff = tail.readUInt32LE(eocd + 16), cd = Buffer.alloc(cdSize);
      await fh.read(cd, 0, cdSize, cdOff);
      for (let i = 0; i + 46 <= cd.length && cd.readUInt32LE(i) === 0x02014b50;) {
        const method = cd.readUInt16LE(i + 10), csize = cd.readUInt32LE(i + 20), nlen = cd.readUInt16LE(i + 28);
        const xlen = cd.readUInt16LE(i + 30), clen = cd.readUInt16LE(i + 32), loff = cd.readUInt32LE(i + 42);
        if (cd.toString('utf8', i + 46, i + 46 + nlen) === 'ppt/presentation.xml') {
          const lh = Buffer.alloc(30); await fh.read(lh, 0, 30, loff);
          const data = Buffer.alloc(csize); await fh.read(data, 0, csize, loff + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28));
          const tag = /<p:sldSz\b[^>]*>/.exec((method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8'))?.[0] || '';
          const cx = +(/\bcx="(\d+)"/.exec(tag)?.[1] || 0), cy = +(/\bcy="(\d+)"/.exec(tag)?.[1] || 0);
          return cx > 0 && cy > 0 ? cx / cy : 0;
        }
        i += 46 + nlen + xlen + clen;
      }
      return 0;
    } catch { return 0; } finally { await fh?.close().catch(() => {}); }
  }
  /** Rognage de la capture du diaporama : barre de titre (haut), marge (bas) et, si la diapositive n'est pas au format de la
   *  fenêtre (A4, 4:3…), les bandes noires que PowerPoint ajoute sur les côtés (ou en haut et en bas) — sinon « Étirer »
   *  étirait aussi ces bandes et l'image ne prenait pas toute la largeur de la sortie. */
  function pptCrop(h, cap, ratio) {
    let c, area;                                                          // area = rapport largeur / hauteur de la zone de la diapositive
    if (cap > 0 && h > 0) { c = { cropT: cap / h, cropB: 0 }; area = 16 / 9; }  // Windows : zone de la diapositive réglée en 16:9 par le script
    else if (h === 768) { c = { cropT: 40 / 768, cropB: 16 / 768 }; area = 1280 / (768 - 56); }   // Mac : fenêtre de 1280 × 768 points
    else { c = { cropT: h > 0 ? 32 / h : 0, cropB: 0 }; area = 16 / 9; }
    c.cropL = 0; c.cropR = 0;
    if (ratio > 0 && ratio < area * 0.98) c.cropL = c.cropR = (1 - ratio / area) / 2;                       // diapositive plus étroite : bandes à gauche et à droite
    else if (ratio > area * 1.02) { const v = (1 - c.cropT - c.cropB) * (1 - area / ratio) / 2; c.cropT += v; c.cropB += v; }   // plus large : en haut et en bas
    return c;
  }
  async function pptLive(args) {
    if (process.platform !== 'darwin' && process.platform !== 'win32') throw Object.assign(new Error('PowerPoint en direct n\'est disponible que sur Mac et Windows.'), { code: 400 });
    let out;
    // Mac : REGIE_FRONT_APP = l'application de bureau à remettre devant après le lancement du diaporama (vide dans le navigateur).
    try { out = await (process.platform === 'darwin' ? run('osascript', [path.join(TOOLS, 'pptlive.applescript'), ...args], 110000, { REGIE_FRONT_APP: opts.frontApp || '' }) : runPs('pptlive.ps1', args, 110000)); }
    catch (e) {
      if (!/aucun diaporama/i.test(e.stderr)) console.warn(`PowerPoint « ${args[0]} » a échoué : ${String(e.stderr || e.message).trim().slice(0, 800)}`);   // erreur complète dans le journal (sauf « pas de diaporama », courant)
      if (/aucun diaporama/i.test(e.stderr)) throw Object.assign(new Error('Aucun diaporama en cours dans PowerPoint : clique sur « Relancer le diaporama ».'), { code: 409 });
      if (/-1743|not authorized|pas autoris/i.test(e.stderr)) throw new Error('macOS a bloqué le pilotage de PowerPoint. Ouvre Réglages Système → Confidentialité et sécurité → Automatisation, et autorise PowerPoint pour l\'application qui a lancé la régie.');
      if (/80040154|introuvable|Class not registered|-600|-10810/i.test(e.stderr)) throw new Error('PowerPoint est introuvable sur cet ordinateur : installe Microsoft PowerPoint pour jouer un diaporama en direct.');
      if (e.killed) throw new Error('PowerPoint n\'a pas répondu : une fenêtre y attend peut-être une réponse.');
      throw new Error('PowerPoint n\'a pas pu exécuter la commande. (' + e.stderr.trim().split('\n').pop().slice(0, 160) + ')');
    }
    const [pos, total, h, cap] = out.split('/').map(Number);
    // Mac, fenêtre de 768 points : 32 de barre de titre + 8 de marge, la diapositive, puis 16 en bas (marge + coins arrondis).
    // Windows : barre de titre mesurée par le script. Plus les bandes noires d'une diapositive qui n'est pas en 16:9.
    const ratio = args[1] ? await slideRatio(args[1]) : 0;
    return { pos: pos || 0, total: total || 0, ...pptCrop(h, cap, ratio) };
  }
  /** Windows : lance un script PowerShell de tools/ (automation COM d'Office). */
  const runPs = (script, args, timeout) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(TOOLS, script), ...args], timeout);
  async function uniqueName(name, from) {                       // from : fichier renommé ; « Video » pour « video » reste le même fichier sur un disque qui ignore la casse
    const ino = f => fs.statSync(path.join(MEDIA, f), { throwIfNoEntry: false })?.ino;
    if (from && (from === name || (from.toLowerCase() === name.toLowerCase() && ino(from) && ino(from) === ino(name)))) return name;
    const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
    let cand = name, i = 2;
    // Ancien nom d'un fichier renommé, ou d'un doublon supprimé : d'autres shows le citent encore, un nouveau fichier ne le prend pas (ils montraient la vidéo d'un autre client).
    const cited = c => !from && idx.alias[c] && fs.existsSync(path.join(MEDIA, idx.alias[c]));
    while (fs.existsSync(path.join(MEDIA, cand)) || cited(cand)) cand = `${base} (${i++})${ext}`;
    return cand;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const p = decodeURIComponent(url.pathname);

      // Seules les pages servies par ce serveur peuvent écrire (bloque un site web tiers qui viserait localhost).
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const origin = req.headers.origin;
        if (origin && !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) return send(res, 403, { error: 'Origine refusée' });
      }

      if (await remote.local(req, res, url)) return;

      if (p === '/api/diag') {                                       // dépannage : dernier état envoyé par la régie et par la sortie
        if (req.method === 'GET') return send(res, 200, diag);
        if (req.method === 'POST') {
          const who = url.searchParams.get('who') === 'sortie' ? 'sortie' : 'regie';
          try { diag[who] = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8')); } catch { /* état illisible : ignoré */ }
          return send(res, 200, { ok: true });
        }
      }

      if (p === '/api/journal') {                                    // enregistreur de diagnostic : une ligne JSON par événement, un fichier par ouverture de la régie
        const JR = path.join(DATA, 'journaux');
        const id = url.searchParams.get('id') || '';
        if (id && !/^[\w-]{1,60}$/.test(id)) return send(res, 400, { error: 'Nom de journal invalide' });
        if (req.method === 'POST' && id) {
          const body = await readBody(req, 4 * 1024 * 1024);
          await fsp.mkdir(JR, { recursive: true });
          const f = path.join(JR, id + '.jsonl'), fresh = !fs.existsSync(f);
          await fsp.appendFile(f, body);
          if (fresh) {                                               // on garde les 30 derniers journaux
            const all = (await fsp.readdir(JR)).filter(n => n.endsWith('.jsonl')).sort();
            for (const n of all.slice(0, -30)) await fsp.unlink(path.join(JR, n)).catch(() => {});
          }
          return send(res, 200, { ok: true });
        }
        if (req.method === 'GET') {
          if (!id) return send(res, 200, (await fsp.readdir(JR).catch(() => [])).filter(n => n.endsWith('.jsonl')).sort().reverse());
          try {
            const buf = await fsp.readFile(path.join(JR, id + '.jsonl'));
            res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="journal-regie-${id}.jsonl"` });
            return res.end(buf);
          } catch { return send(res, 404, { error: 'Journal introuvable' }); }
        }
      }

      if (p === '/api/probleme') {                                   // bouton « ⚑ Problème » : photos, vidéo, état, remarque
        if (req.method === 'GET') return send(res, 200, await problems.list());
        const id = url.searchParams.get('id') || '', f = url.searchParams.get('f') || '';
        if (req.method !== 'POST' || !PB_ID.test(id) || !PB_FILE.test(f)) return send(res, 400, { error: 'Nom invalide' });
        await problems.put(id, f, await readBody(req, 30 * 1024 * 1024));
        return send(res, 200, { ok: true });
      }
      if (p === '/api/diagnostic' && req.method === 'GET') {         // tout réuni dans un seul fichier à envoyer
        const id = url.searchParams.get('id') || '';
        if (!PB_ID.test(id)) return send(res, 400, { error: 'Nom de journal invalide' });
        const buf = await problems.zip(id);
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Cache-Control': 'no-store', 'Content-Length': buf.length, 'Content-Disposition': `attachment; filename="diagnostic-regie-${id}.zip"` });
        return res.end(buf);
      }

      if (p === '/api/version' && req.method === 'GET') {            // date du fichier le plus récent : la sortie se recharge si elle est en retard
        let v = 0;
        const files = ['index.html', 'output.html'];
        for (const d of ['js', 'css']) for (const n of await fsp.readdir(path.join(root, d))) files.push(path.join(d, n));
        for (const f of files) v = Math.max(v, (await fsp.stat(path.join(root, f)).catch(() => ({ mtimeMs: 0 }))).mtimeMs);
        return send(res, 200, { v: Math.round(v) });
      }

      if (p === '/api/show') {
        if (req.method === 'GET') {
          // « null » seulement s'il n'y a vraiment pas encore de show. Toute autre erreur de lecture (fichier verrouillé, trop de
          // fichiers ouverts…) est signalée : sinon la régie repartait d'un show vide et l'enregistrait par-dessus le vrai.
          try {
            const buf = await showTurn(() => fsp.readFile(SHOW));
            if (readable(buf)) return send(res, 200, buf);
            const last = await lastGoodShow(); console.warn(`Le show est illisible (fichier abîmé) : ${last ? 'reprise de ' + last.name : 'aucune sauvegarde valide'}`);
            if (!last) return send(res, 503, { error: 'Le show enregistré est abîmé et aucune sauvegarde n\'est lisible.' });
            res.setHeader('X-Regie-Secours', encodeURIComponent(last.name)); return send(res, 200, last.buf);
          }
          catch (e) {
            if (e.code === 'ENOENT') {                               // pas de show : soit c'est la première fois, soit il a disparu et une sauvegarde existe
              const last = await lastGoodShow(); if (!last) return send(res, 200, 'null');
              console.warn('Le show a disparu : reprise de ' + last.name);
              res.setHeader('X-Regie-Secours', encodeURIComponent(last.name)); return send(res, 200, last.buf);
            }
            console.warn('Lecture du show impossible : ' + e.message); return send(res, 503, { error: fsMessage(e, DATA) }); }
        }
        if (req.method === 'PUT' || req.method === 'POST') {
          const arriving = readBody(req, 200 * 1024 * 1024); arriving.catch(() => {});      // l'erreur est rendue dans la file, ci-dessous
          await showTurn(async () => {                                   // un enregistrement à la fois, dans l'ordre des demandes : deux à la fois mélangeaient leurs contenus
            const body = await arriving; if (!readable(body)) throw new Error('Show invalide'); const parsed = JSON.parse(body.toString('utf8'));        // refuse un JSON invalide
            try { touchRefs(parsed); } catch { /* l'index ne doit jamais empêcher l'enregistrement */ }
            const valid = await showValid();
            if (valid) { await fsp.copyFile(SHOW, SHOW + '.bak').catch(() => {}); await backupShow(); }
            else if (valid === false && !abimeKept) { abimeKept = true; await fsp.copyFile(SHOW, path.join(DATA, `show-abime-${Date.now()}.json`)).catch(() => { abimeKept = false; }); }      // illisible : gardé de côté, jamais copié sur une bonne sauvegarde
            await writeSafe(SHOW, body).catch(e => { throw Object.assign(new Error(fsMessage(e, DATA)), { code: e.code }); }); showOk = true; abimeKept = false;
          });
          return send(res, 200, { ok: true });
        }
      }

      if (p === '/api/show/copie' && req.method === 'POST') {        // show sur le point d'être remplacé, ou copie de la régie écartée : gardé dans backups/
        const body = await readBody(req, 200 * 1024 * 1024); if (!readable(body)) return send(res, 400, { error: 'Show invalide' });
        try { return send(res, 200, { ok: true, name: await keepCopy(body, url.searchParams.get('motif') === 'ecarte' ? 'ecarte' : 'remplace') }); } catch (e) { return send(res, 500, { error: fsMessage(e, BACKUPS) }); }
      }

      if (p === '/api/media') {
        if (req.method === 'GET') return send(res, 200, await listMedia());
        if (req.method === 'POST') {
          const name = safeName(url.searchParams.get('name'));
          if (!name) return send(res, 400, { error: 'Type de fichier non pris en charge (vidéo mp4/mov/webm ou image).' });
          let final = name, dup = false;
          const tmp = path.join(MEDIA, '.envoi-' + Date.now() + '-' + Math.random().toString(36).slice(2));
          const h = crypto.createHash('sha256'); let size = 0;
          try {
            await fsp.mkdir(MEDIA, { recursive: true });              // dossier supprimé ou déplacé entre-temps : on le recrée
            req.on('data', c => { h.update(c); size += c.length; });
            await receiveTo(req, tmp);
            const hash = h.digest('hex');
            await mediaTurn(async () => {                              // nom choisi au moment de ranger, un fichier à la fois : deux envois du même nom s'écrasaient
              const same = await findSame(size, hash);
              if (same) { dup = true; final = same; await fsp.rm(tmp, { force: true }); (idx.media[same] ||= {}).lastUsed = Date.now(); saveIdx(); return; }      // déjà dans le dossier : pas de doublon
              final = await uniqueName(name);
              await fsp.rename(tmp, path.join(MEDIA, final));
              const st = await fsp.stat(path.join(MEDIA, final));
              idx.media = put(idx.media, final, { size, mtime: Math.round(st.mtimeMs), hash, lastUsed: Date.now() }); idx.alias = without(idx.alias, final); saveIdx();
            });
            if (dup) return send(res, 200, { ok: true, name: final, url: '/media/' + encodeURIComponent(final), dup });
            if (isVideo(final)) opt.add(final);                         // vidéo lourde (4K, H.265…) : copie allégée en arrière-plan
          } catch (e) { req.resume(); await fsp.rm(tmp, { force: true }).catch(() => {}); return send(res, 500, { error: fsMessage(e, MEDIA) }); }
          return send(res, 200, { ok: true, name: final, url: '/media/' + encodeURIComponent(final) });
        }
        if (req.method === 'DELETE') {
          const name = storedName(url.searchParams.get('name'));
          if (!name) return send(res, 400, { error: 'Nom invalide' });
          opt.forget(name);                                           // d'abord : une conversion en cours tient le fichier ouvert (Windows)
          await fsp.rm(path.join(MEDIA, name), { force: true, maxRetries: 5, retryDelay: 200 });
          return send(res, 200, { ok: true });
        }
      }

      if (p === '/api/optimise') {                                  // vidéos allégées : état, taille du mur, pause pendant le show, ajout à la main
        if (req.method === 'GET') {
          if (url.searchParams.has('scan')) opt.scan((await listMedia()).filter(m => m.type === 'video').map(m => m.name)).catch(() => {});
          return send(res, 200, opt.status());
        }
        if (req.method === 'POST') {
          let b; try { b = JSON.parse((await readBody(req, 100000)).toString('utf8') || '{}'); } catch { return send(res, 400, { error: 'Requête invalide' }); }
          if (b.comp) opt.setComp(b.comp);
          if (typeof b.pause === 'boolean') opt.pause(b.pause);
          // Fichiers qui viennent d'être importés : leur format est lu tout de suite, même sortie ouverte (rien n'est converti).
          const look = (Array.isArray(b.look) ? b.look.slice(0, 500) : []).map(n => storedName(n)).filter(n => n && isVideo(n) && fs.existsSync(path.join(MEDIA, n)));
          if (look.length) await opt.scan(look, true).catch(() => {});
          for (const n of Array.isArray(b.add) ? b.add : []) { const name = storedName(n); if (name && isVideo(name) && fs.existsSync(path.join(MEDIA, name))) opt.add(name); }
          return send(res, 200, opt.status());
        }
      }

      if (p === '/api/rename' && req.method === 'POST') {           // renommer un média, un PowerPoint en direct ou un document gardé par la régie
        const kind = url.searchParams.get('kind');
        const to = cutName(String(url.searchParams.get('to') || '').normalize('NFC').replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_').trim(), 80);
        if (!to || to.startsWith('.')) return send(res, 400, { error: 'Nom invalide' });
        if (kind === 'media') {
          const name = storedName(url.searchParams.get('name'));
          if (!name || !fs.existsSync(path.join(MEDIA, name))) return send(res, 404, { error: 'Fichier introuvable' });
          const ext = path.extname(name), want = to.toLowerCase().endsWith(ext.toLowerCase()) ? to : to + ext;
          const final = await mediaTurn(async () => {
            const f = await uniqueName(want, name);
            if (f === name) return f;
            const before = JSON.stringify(idx.alias); await fsp.rename(path.join(MEDIA, name), path.join(MEDIA, f));
            // Les autres shows citent encore l'ancien nom, ou un doublon qui y menait : tous mènent au nouveau.
            idx.alias = redirect(idx.alias, name, f); idx.media = moved(idx.media, name, f);
            opt.rename(name, f);
            try { await flushIdx(); } catch (e) {                    // redirection pas écrite (disque plein) : on remet l'ancien nom, sinon le clip était perdu à la fermeture
              await fsp.rename(path.join(MEDIA, f), path.join(MEDIA, name)); idx.alias = JSON.parse(before); idx.media = moved(idx.media, f, name); opt.rename(f, name);
              throw new Error(fsMessage(e, DATA), { cause: e });
            }
            return f;      // tout de suite sur le disque : l'application peut se fermer juste après
          });
          return send(res, 200, { ok: true, name: final, url: '/media/' + encodeURIComponent(final) });
        }
        if (kind === 'ppt') {
          const name = realPpt(presName(url.searchParams.get('name')));
          if (!name || !fs.existsSync(path.join(PRES, name))) return send(res, 404, { error: 'Fichier introuvable' });
          const ext = path.extname(name), final = to.toLowerCase().endsWith(ext.toLowerCase()) ? to : to + ext;
          if (!presName(final)) return send(res, 400, { error: 'Nom invalide' });
          const ino = f => fs.statSync(path.join(PRES, f), { throwIfNoEntry: false })?.ino, same = final.toLowerCase() === name.toLowerCase() && ino(final) === ino(name);      // « q » pour « Q » : le même fichier
          if (final !== name && !same && fs.existsSync(path.join(PRES, final))) return send(res, 409, { error: 'Un PowerPoint porte déjà ce nom' });
          await fsp.rename(path.join(PRES, name), path.join(PRES, final));
          await fsp.rename(path.join(PRES, '.vignettes', name + '.png'), path.join(PRES, '.vignettes', final + '.png')).catch(() => {});
          if (final !== name) { idx.pptAlias = redirect(idx.pptAlias, name, final); idx.ppt = moved(idx.ppt, name, final); await flushIdx().catch(() => {}); }
          return send(res, 200, { ok: true, name: final });
        }
        if (kind === 'doc') {                                        // le dossier (id) ne bouge pas : seul le nom affiché change
          const id = docId(url.searchParams.get('name')), file = id && path.join(DOCD, id, 'meta.json');
          if (!file || !fs.existsSync(file)) return send(res, 404, { error: 'Document introuvable' });
          const meta = JSON.parse(await fsp.readFile(file, 'utf8')); meta.src ||= meta.name; meta.name = to;
          await writeSafe(file, JSON.stringify(meta));
          return send(res, 200, { ok: true, ...meta });
        }
        return send(res, 400, { error: 'Type inconnu' });
      }

      if (p === '/api/import-doc' && req.method === 'POST') {
        const max = Math.max(1280, Math.min(3840, +url.searchParams.get('max') || 1920));
        try {
          const r = await importDoc(req, url.searchParams.get('name'), max);
          if (r.pdfFile) {                                          // la régie fera les images elle-même : on lui renvoie le PDF
            let buf; try { buf = await fsp.readFile(r.pdfFile); } finally { fsp.rm(r.work, { recursive: true, force: true }).catch(() => {}); }
            return send(res, 200, buf, 'application/pdf');
          }
          return send(res, 200, { ok: true, ...r });
        } catch (e) { req.resume(); return send(res, e.code || 500, { error: String(e.message || e) }); }
      }
      if (p === '/api/doc-page' && req.method === 'POST') {            // une page rendue par la régie (pdf.js)
        const tok = pageTok(url.searchParams.get('tok')), i = Math.round(+url.searchParams.get('i'));
        if (!tok || !(i >= 1 && i <= 999)) { req.resume(); return send(res, 400, { error: 'Page invalide' }); }
        try { await saveDocPage(req, tok, i); return send(res, 200, { ok: true }); }
        catch (e) { req.resume(); return send(res, e.code || 500, { error: fsMessage(e, DATA) }); }
      }
      if (p === '/api/doc-done' && req.method === 'POST') {            // toutes les pages sont arrivées : on range le document
        const tok = pageTok(url.searchParams.get('tok'));
        if (!tok) return send(res, 400, { error: 'Document invalide' });
        try { return send(res, 200, { ok: true, ...(await finishDocPages(tok, url.searchParams.get('name') || 'Document')) }); }
        catch (e) { return send(res, e.code || 500, { error: fsMessage(e, DATA) }); }
      }

      if (p === '/api/ppt/open' && req.method === 'POST') {          // envoi du fichier + lancement du diaporama en fenêtre
        const name = presName(url.searchParams.get('name'));
        if (!name) { req.resume(); return send(res, 400, { error: 'Ce n\'est pas un fichier PowerPoint (.pptx, .ppt, .ppsx).' }); }
        await fsp.mkdir(PRES, { recursive: true });
        let file = path.join(PRES, name);
        const tmp = file + '.envoi';
        try { await receiveTo(req, tmp); } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
        let finalName = name;
        try { finalName = await placePres(tmp, name); }
        catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
        file = path.join(PRES, finalName);
        try { return send(res, 200, { ok: true, file: finalName, ...(await pptLive(['open', file])) }); }
        catch (e) { return send(res, e.code || 500, { error: String(e.message || e) }); }
      }
      if (p === '/api/docs') {                                       // documents à pages gardés par la régie
        if (req.method === 'GET') {
          const out = [];
          for (const d of await fsp.readdir(DOCD).catch(() => [])) {
            try { out.push(JSON.parse(await fsp.readFile(path.join(DOCD, d, 'meta.json'), 'utf8'))); } catch { /* dossier incomplet : ignoré */ }
          }
          return send(res, 200, out.sort((a, b) => String(a.name).localeCompare(String(b.name), 'fr', { numeric: true })));
        }
        if (req.method === 'DELETE') {
          const id = docId(url.searchParams.get('id'));
          if (!id) return send(res, 400, { error: 'Nom invalide' });
          await fsp.rm(path.join(DOCD, id), { recursive: true, force: true });
          return send(res, 200, { ok: true });
        }
      }
      if (p === '/api/storage' && req.method === 'GET') return send(res, 200, await storage());
      if (p === '/api/storage/dedupe' && req.method === 'POST') return send(res, 200, { ok: true, ...(await dedupe()) });
      if (p === '/api/storage/clean' && req.method === 'POST') {
        const days = Math.max(1, Math.min(3650, Math.round(+url.searchParams.get('days') || 0)));
        if (!+url.searchParams.get('days')) return send(res, 400, { error: 'Nombre de jours manquant' });
        try { return send(res, 200, { ok: true, ...(await cleanUnused(days, url.searchParams.get('dry') === '1')) }); } catch (e) { return send(res, e.code === 409 ? 409 : 500, { error: String(e.message || e) }); }
      }
      if (p === '/api/storage/auto' && req.method === 'POST') {
        idx.autoClean = Math.max(0, Math.min(3650, Math.round(+url.searchParams.get('days') || 0))); saveIdx();
        return send(res, 200, { ok: true, autoClean: idx.autoClean });
      }
      if (p === '/api/ppt/list' && req.method === 'GET') {           // PowerPoint « en direct » gardés par la régie (pour la médiathèque)
        const out = [];
        for (const name of await fsp.readdir(PRES).catch(() => [])) {
          if (!presName(name) || name.startsWith('~$')) continue;                // ~$… : fichier verrou créé par PowerPoint
          const st = await fsp.stat(path.join(PRES, name)).catch(() => null);
          if (st?.isFile()) out.push({ name, size: st.size, mtime: st.mtimeMs });
        }
        return send(res, 200, out.sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true })));
      }
      if (p === '/api/ppt/thumb' && req.method === 'GET') {          // vignette de la première diapositive (Coup d'œil de macOS)
        const name = realPpt(presName(url.searchParams.get('name'))), file = name && path.join(PRES, name);
        if (!file || !fs.existsSync(file)) return send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
        const dir = path.join(PRES, '.vignettes'), png = path.join(dir, name + '.png');
        const fresh = await Promise.all([fsp.stat(png), fsp.stat(file)]).then(([a, b]) => a.mtimeMs >= b.mtimeMs).catch(() => false);
        if (!fresh) {
          if (process.platform !== 'darwin' && process.platform !== 'win32') return send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
          await fsp.mkdir(dir, { recursive: true });
          if (process.platform === 'darwin') await run('qlmanage', ['-t', '-s', '480', '-o', dir, file], 25000).catch(() => {});
          else await runPs('pptexport.ps1', [file, path.join(dir, name + '-'), '480', '1', 'PNG'], 60000).then(() => fsp.rename(path.join(dir, name + '-001.png'), png)).catch(() => {});
        }
        return serveFile(req, res, png, false);
      }
      if (p === '/api/ppt' && req.method === 'DELETE') {
        const name = presName(url.searchParams.get('name'));
        if (!name) return send(res, 400, { error: 'Nom invalide' });
        await fsp.rm(path.join(PRES, name), { force: true });
        await fsp.rm(path.join(PRES, '.vignettes', name + '.png'), { force: true });
        return send(res, 200, { ok: true });
      }
      if (p === '/api/ppt/cmd' && req.method === 'POST') {           // suivant / précédent / début / position / relancer / arrêter
        const act = url.searchParams.get('do');
        try {
          if (act === 'open') {
            const name = realPpt(presName(url.searchParams.get('file')));
            if (!name || !fs.existsSync(path.join(PRES, name))) return send(res, 404, { error: 'Ce PowerPoint n\'est plus dans la régie : importe-le à nouveau.' });
            return send(res, 200, { ok: true, ...(await pptLive(['open', path.join(PRES, name)])) });
          }
          if (!['next', 'prev', 'first', 'pos', 'stop', 'park'].includes(act)) return send(res, 400, { error: 'Commande inconnue' });
          // Le fichier désigne LE diaporama à piloter : sinon « suivant » visait le premier diaporama ouvert dans PowerPoint.
          const name = realPpt(presName(url.searchParams.get('file')));
          return send(res, 200, { ok: true, ...(await pptLive(name ? [act, path.join(PRES, name)] : [act])) });
        } catch (e) { return send(res, e.code || 500, { error: String(e.message || e) }); }
      }

      if (p === '/api/open-media' && req.method === 'POST') {
        const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
        execFile(cmd, [MEDIA], () => {});
        return send(res, 200, { ok: true, path: MEDIA });
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Méthode non autorisée' });

      if (p.startsWith('/doc/')) {                                   // une page d'un document : /doc/<nom>/003.jpg
        const [id, page] = p.slice(5).split('/');
        if (!docId(id) || !/^\d{3,4}\.jpg$/.test(page || '')) return send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
        return serveFile(req, res, path.join(DOCD, id, page), true);
      }
      if (p.startsWith('/media-opt/')) {                             // copie allégée d'une vidéo (seulement une copie connue)
        const f = opt.fileFor(p.slice(11));
        return f ? serveFile(req, res, f, true) : send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
      }
      if (p.startsWith('/media/')) {
        const name = storedName(p.slice(7));
        if (!name) return send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
        return serveFile(req, res, path.join(MEDIA, realName(name)), true);
      }

      const rel = p === '/' ? 'index.html' : p.slice(1);
      const ok = STATIC.has(rel) || /^(js|css)\/[\w.-]+\.(js|css)$/.test(rel);
      if (!ok) return send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
      return serveFile(req, res, path.join(root, rel), false);
    } catch (e) {
      if (!res.headersSent) send(res, 500, { error: String(e.message || e) }); else res.destroy();
    }
  });

  server.requestTimeout = 0;                                  // une vidéo de 9 Go sur une clé lente dépasse les 5 minutes permises d'office
  return new Promise((resolve, reject) => {
    server.once('error', e => { opt.stop(); remote.stop().finally(() => reject(e)); });
    server.listen(opts.port ?? 4400, opts.host || '127.0.0.1', () => {
      const port = server.address().port, url = 'http://localhost:' + port;
      remote.start();
      // Ménage du disque : seulement une fois ce serveur vraiment ouvert. Port déjà pris = un autre serveur travaille dans ces dossiers (ou nous au
      // 2e essai) : le ménage du serveur refusé effaçait la copie allégée en cours de fabrication.
      setTimeout(() => { opt.tidy().catch(() => {}); leftovers().catch(() => {}); }, 3000);
      if (idx.autoClean > 0) setTimeout(() => cleanUnused(idx.autoClean).then(r => { if (r.files.length) diag.nettoyage = { at: new Date().toISOString(), ...r }; }).catch(() => {}), 15000);
      resolve({ server, port, url, root, dataDir: DATA, mediaDir: MEDIA, optimiser: opt, remote, leftovers, close: async () => { opt.stop(); if (idxT) await flushIdx().catch(() => {}); await remote.stop(); return new Promise(r => server.close(r)); } });
    });
  });
}

// Lancé directement (`node serve.js [port]`) : on écoute sur le port demandé et on l'affiche.
const launchedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (launchedDirectly) {
  startServer({ port: +(process.env.PORT || process.argv[2] || 4400) })
    .then(s => console.log('Régie LED : ' + s.url))
    .catch(e => { console.error('Impossible de démarrer le serveur : ' + e.message); process.exit(1); });
}
