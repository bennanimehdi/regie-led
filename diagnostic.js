/* Régie LED — bouton « ⚑ Problème » : range ce qui a été capturé (photos, vidéo, état) dans data/problemes/<id>/, et réunit tout ce
 * qu'il faut pour analyser un bug dans UN fichier zip : journaux, problèmes signalés, show (sans les vidéos), liste des médias,
 * messages techniques. Rien ne quitte l'ordinateur : c'est Mehdi qui enregistre ce fichier et l'envoie. */
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';

const deflate = promisify(zlib.deflateRaw);
const KEEP = 20, IN_ZIP = 10, LOG_TAIL = 2 * 1024 * 1024;
export const PB_ID = /^[\w-]{1,60}$/, PB_FILE = /^[\w-]{1,60}\.(jpg|webm|json|txt)$/;

// zlib.crc32 n'existe pas avant Node 22.2 (version navigateur lancée avec un Node plus ancien).
const TABLE = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
export const crc = buf => { let c = 0xffffffff; for (const b of buf) c = TABLE[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const crc32 = zlib.crc32 || crc;

/** Fichier zip (compression standard, lisible par Windows et Mac). entries = [{ name, data: Buffer }]. */
export async function makeZip(entries, date = new Date()) {
  const parts = [], central = []; let off = 0;
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1), day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  for (const { name, data } of entries) {
    const n = Buffer.from(name, 'utf8'), small = await deflate(data), pack = small.length < data.length, body = pack ? small : data;
    const h = Buffer.alloc(26);                                   // partie commune aux deux en-têtes
    h.writeUInt16LE(20, 0); h.writeUInt16LE(0x800, 2); h.writeUInt16LE(pack ? 8 : 0, 4); h.writeUInt16LE(time, 6); h.writeUInt16LE(day, 8);
    h.writeUInt32LE(crc32(data), 10); h.writeUInt32LE(body.length, 14); h.writeUInt32LE(data.length, 18); h.writeUInt16LE(n.length, 22);
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), h, n, body);
    const tail = Buffer.alloc(14); tail.writeUInt32LE(off, 10);
    central.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), h, tail, n);
    off += 30 + n.length + body.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1'); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, dir, end]);
}

export function createDiagnostic({ dataDir, mediaDir, logFile }) {
  const DIR = path.join(dataDir, 'problemes'), JR = path.join(dataDir, 'journaux');
  const read = f => fsp.readFile(f).catch(() => null);
  const json = async f => { try { return JSON.parse(String(await fsp.readFile(f))); } catch { return null; } };
  const ids = async () => (await fsp.readdir(DIR).catch(() => [])).filter(n => PB_ID.test(n)).sort().reverse();      // le plus récent d'abord
  return {
    /** Ajoute un fichier à un problème (photo, vidéo, état, remarque). Les 20 derniers problèmes sont gardés. */
    async put(id, name, body) {
      const d = path.join(DIR, id);
      await fsp.mkdir(d, { recursive: true });
      await fsp.writeFile(path.join(d, name), body);
      for (const old of (await ids()).slice(KEEP)) await fsp.rm(path.join(DIR, old), { recursive: true, force: true }).catch(() => {});
    },
    async list() {
      const out = [];
      for (const id of await ids()) {
        const d = path.join(DIR, id), files = await fsp.readdir(d).catch(() => []), meta = await json(path.join(d, 'etat.json'));
        out.push({ id, heure: meta?.heure || '', note: String(await read(path.join(d, 'remarque.txt')) || ''), photos: files.filter(f => f.endsWith('.jpg')).length, videos: files.filter(f => f.endsWith('.webm')).length });
      }
      return out;
    },
    /** Le fichier à envoyer. `journal` = journal de la régie ouverte. */
    async zip(journal) {
      const entries = [], add = (name, data) => { if (data) entries.push({ name, data }); }, pbs = (await ids()).slice(0, IN_ZIP);
      const all = (await fsp.readdir(JR).catch(() => [])).filter(n => n.endsWith('.jsonl')).sort().reverse();
      const want = new Set([journal + '.jsonl', ...all.slice(0, 3)]);                // la régie ouverte, les 3 derniers, et ceux des problèmes
      for (const id of pbs) {
        const d = path.join(DIR, id), meta = await json(path.join(d, 'etat.json'));
        if (meta?.journal) want.add(meta.journal + '.jsonl');
        for (const f of (await fsp.readdir(d).catch(() => [])).filter(n => PB_FILE.test(n)).sort()) add(`problemes/${id}/${f}`, await read(path.join(d, f)));
      }
      for (const n of all) if (want.has(n)) add('journaux/' + n, await read(path.join(JR, n)));
      add('show.json', await read(path.join(dataDir, 'show.json')));
      add('fichiers.json', await read(path.join(dataDir, 'fichiers.json')));
      const media = [];
      for (const n of await fsp.readdir(mediaDir).catch(() => [])) { const s = await fsp.stat(path.join(mediaDir, n)).catch(() => null); if (s?.isFile()) media.push(`${(s.size / 1e6).toFixed(1)} Mo\t${n}`); }
      add('medias.txt', Buffer.from(media.join('\n') + '\n'));
      const log = logFile && await read(logFile);
      if (log) add('regie-led.log', log.subarray(-LOG_TAIL));
      add('LISEZ-MOI.txt', Buffer.from('Fichier de diagnostic Régie LED.\r\nIl contient : journaux, problèmes signalés (photos, vidéos), show (noms des clips, textes), liste des médias (pas les fichiers), messages techniques.\r\nÀ envoyer seulement à la personne qui répare le logiciel, pas sur une page publique.\r\n'));
      return makeZip(entries);
    },
  };
}
