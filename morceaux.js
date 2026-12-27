/* Régie LED — vidéos MP4 « en morceaux ».
 * Beaucoup de vidéos téléchargées sont faites de centaines de petits morceaux (moof + mdat) sans sommaire. Avant d'afficher la première image, Chromium doit
 * alors les parcourir tous, avec une demande au serveur par morceau : 1 s sur le Mac, 2 à 3 s sur le Lenovo pour un clip de 16 minutes (27/12, vraies
 * vidéos de Mehdi). Ici, le serveur ajoute AU VOL le sommaire qui manque (des boîtes « sidx », comme en ont les vidéos des sites de lecture en ligne).
 * Il en faut un par piste : avec celui de l'image seule, un saut loin dans la vidéo prenait jusqu'à 4 s (tout le son était relu depuis l'ancienne position).
 * Le fichier sur le disque n'est jamais modifié. Au moindre doute sur sa structure, il est envoyé tel quel, comme avant. */
import fsp from 'node:fs/promises';

const MAX_MOOV = 4 * 1024 * 1024, MAX_MOOF = 1024 * 1024, MIN_PARTS = 8, MAX_PARTS = 65535, KEEP = 500;

/** Boîtes contenues dans un tampon : [{ k, p (début), d (début du contenu), e (fin) }] ; null si mal formé. */
function boxes(b, p = 0, end = b.length) {
  const out = [];
  while (p + 8 <= end) {
    let l = b.readUInt32BE(p), d = p + 8; const k = b.toString('latin1', p + 4, p + 8);
    if (l === 1) { if (p + 16 > end) return null; l = Number(b.readBigUInt64BE(p + 8)); d = p + 16; }
    if (l < d - p || p + l > end) return null;
    out.push({ k, p, d, e: p + l }); p += l;
  }
  return p === end ? out : null;
}
const one = (b, x, k) => (x && boxes(b, x.d, x.e) || []).find(y => y.k === k) || null;
const all = (b, x, k) => (x && boxes(b, x.d, x.e) || []).filter(y => y.k === k);

/** Pistes image et son décrites par moov : [{ id, scale, dur (durée par défaut d'un échantillon), video }] ; null si le fichier n'est pas « en morceaux » ou sort de l'ordinaire. */
function tracks(b) {
  const moov = boxes(b)?.[0], mvex = one(b, moov, 'mvex'); if (!mvex) return null;
  const V = [];
  for (const t of all(b, moov, 'trak')) {
    const tk = one(b, t, 'tkhd'), md = one(b, t, 'mdia'), h = one(b, md, 'hdlr'), mh = one(b, md, 'mdhd'), stbl = one(b, one(b, md, 'minf'), 'stbl'); if (!tk || !h || !mh || !stbl) return null;
    for (const k of ['stco', 'co64']) { const c = one(b, stbl, k); if (c && b.readUInt32BE(c.d + 4)) return null; }      // des images sont aussi décrites dans moov : positions fixes, ne rien décaler
    const e = one(b, one(b, t, 'edts'), 'elst');                                                           // piste qui commence par un vide : les heures du sommaire seraient fausses (image figée après un saut)
    if (e) { const w = b[e.d] === 1, n = b.readUInt32BE(e.d + 4); for (let i = 0; i < n; i++) if (w ? b.readBigInt64BE(e.d + 16 + 20 * i) < 0n : b.readInt32BE(e.d + 12 + 12 * i) < 0) return null; }
    const type = b.toString('latin1', h.d + 8, h.d + 12); if (type !== 'vide' && type !== 'soun') return null;
    V.push({ id: b.readUInt32BE(tk.d + (b[tk.d] === 1 ? 20 : 12)), scale: b.readUInt32BE(mh.d + (b[mh.d] === 1 ? 20 : 12)), dur: 0, flags: 0, video: type === 'vide' });
  }
  if (V.filter(v => v.video).length !== 1 || V.some(v => !v.scale) || new Set(V.map(v => v.id)).size !== V.length) return null;
  for (const t of all(b, mvex, 'trex')) { const v = V.find(x => x.id === b.readUInt32BE(t.d + 4)); if (v) { v.dur = b.readUInt32BE(t.d + 12); v.flags = b.readUInt32BE(t.d + 20); } }
  return V.sort((a, c) => c.video - a.video);
}

/** Un morceau : { at: [heure de début par piste, null si absente], dur: [durée par piste], fix (positions absolues à décaler, dans le tampon) } ; null si inconnu. */
function part(b, V) {
  const moof = boxes(b)?.[0], out = { at: V.map(() => null), dur: V.map(() => 0), fix: [] }, T = all(b, moof, 'traf'); if (!T.length) return null;
  for (const t of T) {
    const B = boxes(b, t.d, t.e), h = B?.find(x => x.k === 'tfhd'); if (!h || B.some(x => x.k === 'saio' || x.k === 'senc')) return null;
    const f = b.readUIntBE(h.d + 1, 3), id = b.readUInt32BE(h.d + 4), i = V.findIndex(v => v.id === id); if (i < 0) return null; let p = h.d + 8, dur = V[i].dur, fl = V[i].flags;
    if (f & 1) { out.fix.push(p); p += 8; } if (f & 2) p += 4; if (f & 8) { dur = b.readUInt32BE(p); p += 4; } if (f & 16) p += 4; if (f & 32) fl = b.readUInt32BE(p);
    const d = B.find(x => x.k === 'tfdt'); if (!d || out.at[i] !== null) return null;
    out.at[i] = b[d.d] === 1 ? Number(b.readBigUInt64BE(d.d + 4)) : b.readUInt32BE(d.d + 4);
    let first = V[i].video;
    for (const r of B.filter(x => x.k === 'trun')) {
      const g = b.readUIntBE(r.d + 1, 3), n = b.readUInt32BE(r.d + 4); let q = r.d + 8 + (g & 1 ? 4 : 0) + (g & 4 ? 4 : 0); const step = [0x100, 0x200, 0x400, 0x800].reduce((a, k) => a + (g & k ? 4 : 0), 0);
      if (q + n * step > r.e) return null;
      // Un morceau qui ne commence pas par une image complète : après un saut, Chromium repartirait de bien plus loin (1,2 s au lieu de 0,02).
      if (first && n) { first = false; if ((g & 4 ? b.readUInt32BE(q - 4) : g & 0x400 ? b.readUInt32BE(q + (g & 0x100 ? 4 : 0) + (g & 0x200 ? 4 : 0)) : fl) & 0x10000) return null; }
      if (!(g & 0x100)) out.dur[i] += n * dur; else for (let k = 0; k < n; k++, q += step) out.dur[i] += b.readUInt32BE(q);
    }
  }
  return out.at[0] === null ? null : out;
}

/** Une boîte sidx (version 1) : tous les morceaux, avec leur taille et leur durée pour cette piste. skip = octets entre cette boîte et le premier morceau. */
function sidx(v, i, parts, skip) {
  const n = parts.length, b = Buffer.alloc(40 + 12 * n), at = []; let fin = 0;
  for (const [k, x] of parts.entries()) { at.push(x.at[i] ?? (k ? fin : 0)); if (k && at[k] < at[k - 1]) return null; fin = at[k] + x.dur[i]; }      // son plus court que l'image : morceaux de durée nulle
  b.writeUInt32BE(b.length, 0); b.write('sidx', 4, 'latin1'); b[8] = 1; b.writeUInt32BE(v.id, 12); b.writeUInt32BE(v.scale, 16);
  b.writeBigUInt64BE(BigInt(at[0]), 20); b.writeBigUInt64BE(BigInt(skip), 28); b.writeUInt16BE(n, 38);
  for (const [k, x] of parts.entries()) {
    const len = x.end - x.p, dur = k < n - 1 ? at[k + 1] - at[k] : x.dur[i]; if (len >= 2 ** 31 || dur < 0 || dur >= 2 ** 32 || (v.video && !dur)) return null;
    b.writeUInt32BE(len, 40 + 12 * k); b.writeUInt32BE(dur, 44 + 12 * k); b.writeUInt32BE(0x90000000, 48 + 12 * k);
  }
  return b;
}

/** Sommaire d'un fichier ouvert : { cut (où il s'insère), add (la boîte), size (taille vue par le lecteur), fix [{ at, b }] } ; null = à envoyer tel quel. */
export async function plan(fh, size) {
  const read = async (p, n) => { const b = Buffer.alloc(n), { bytesRead } = await fh.read(b, 0, n, p); return bytesRead === n ? b : null; };
  let p = 0, v = null, cut = 0, open = null; const parts = [], fix = [];
  while (p + 8 <= size) {
    const h = await read(p, Math.min(16, size - p)); if (!h) return null;
    let l = h.readUInt32BE(0); const k = h.toString('latin1', 4, 8); if (l === 1) l = h.length === 16 ? Number(h.readBigUInt64BE(8)) : 0;
    if (l < 8 || p + l > size) return null;
    if (k === 'moov') { if (v || l > MAX_MOOV) return null; const b = await read(p, l); v = b && tracks(b); if (!v) return null; cut = p + l; }
    else if (k === 'moof') {
      if (!v || open || l > MAX_MOOF || parts.length >= MAX_PARTS) return null; const b = await read(p, l), x = b && part(b, v); if (!x) return null;
      if (parts.length ? p !== parts.at(-1).end || x.at[0] <= parts.at(-1).at[0] : p !== cut) return null;
      open = { p, at: x.at, dur: x.dur }; for (const q of x.fix) fix.push({ at: p + q, to: b.readBigUInt64BE(q) });
    } else if (k === 'mdat') { if (!v) return null; if (!open) return null; parts.push({ ...open, end: p + l }); open = null; }
    else if (k === 'mfra' && v && parts.length && !open) break;                                      // ancien sommaire, que Chromium n'utilise pas : positions devenues fausses, laissé de côté
    else if (v || k === 'sidx') return null;                                                         // déjà un sommaire, ou structure inhabituelle
    p += l;
  }
  if (!v || open || parts.length < MIN_PARTS) return null;
  const last = parts.at(-1), S = v.map((x, i) => sidx(x, i, parts, (v.length - 1 - i) * (40 + 12 * parts.length))); if (S.includes(null)) return null; const add = Buffer.concat(S);
  return { cut, add, size: last.end + add.length, fix: fix.map(x => { const b = Buffer.alloc(8); b.writeBigUInt64BE(x.to + BigInt(add.length)); return { at: x.at + add.length, b }; }) };
}

const known = new Map();
/** Sommaire de ce fichier, calculé une seule fois tant qu'il ne change pas. Lecture ratée (fichier occupé) : envoyé tel quel jusqu'au bout, sinon sa taille changerait en pleine lecture. */
export function planOf(file, st) {
  const key = `${file}|${st.size}|${st.mtimeMs}`; let r = known.get(key);
  if (!r) {
    r = (async () => { const fh = await fsp.open(file, 'r'); try { return await plan(fh, st.size); } finally { await fh.close(); } })().catch(() => null);
    known.set(key, r); if (known.size > KEEP) known.delete(known.keys().next().value);
  }
  return r;
}

/** Octets start à end (compris) du fichier vu avec son sommaire. */
export async function* bytes(file, m, start, end) {
  const n = m.add.length, fh = await fsp.open(file, 'r');
  try {
    let p = start;
    while (p <= end) {
      if (p >= m.cut && p < m.cut + n) { const b = m.add.subarray(p - m.cut, Math.min(n, end + 1 - m.cut)); yield b; p += b.length; continue; }
      const before = p < m.cut, want = Math.min(256 * 1024, (before ? Math.min(end + 1, m.cut) : end + 1) - p), b = Buffer.alloc(want), { bytesRead } = await fh.read(b, 0, want, before ? p : p - n);
      if (!bytesRead) throw new Error('fichier raccourci pendant la lecture');
      let i = 0, j = m.fix.length; while (i < j) { const q = (i + j) >> 1; if (m.fix[q].at + 8 <= p) i = q + 1; else j = q; }
      for (; i < m.fix.length && m.fix[i].at < p + bytesRead; i++) for (let q = 0; q < 8; q++) { const o = m.fix[i].at + q - p; if (o >= 0 && o < bytesRead) b[o] = m.fix[i].b[q]; }
      yield b.subarray(0, bytesRead); p += bytesRead;
    }
  } finally { await fh.close(); }
}
