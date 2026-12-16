/* Régie LED — QR code (adresse de la télécommande), sans dépendance et sans internet.
 * Mode octets, correction L, versions 1 à 5 (106 caractères au plus) : un seul bloc de correction, ce qui garde le code court. */
const DATA = [0, 19, 34, 55, 80, 108], ECC = [0, 7, 10, 15, 20, 26];
const EXP = [], LOG = [];
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
const mul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

function correction(data, n) {
  let g = [1];
  for (let i = 0; i < n; i++) { const h = [...g, 0]; for (let j = 0; j < g.length; j++) h[j + 1] ^= mul(g[j], EXP[i]); g = h; }
  const r = [...data, ...Array(n).fill(0)];
  for (let i = 0; i < data.length; i++) { const k = r[i]; if (k) for (let j = 0; j <= n; j++) r[i + j] ^= mul(g[j], k); }
  return r.slice(data.length);
}
const MASKS = [(r, c) => (r + c) % 2, r => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3, (r, c) => ((r >> 1) + Math.floor(c / 3)) % 2,
  (r, c) => r * c % 2 + r * c % 3, (r, c) => (r * c % 2 + r * c % 3) % 2, (r, c) => ((r + c) % 2 + r * c % 3) % 2];

/** Défauts de lisibilité d'un dessin : longues suites et gros blocs d'une même couleur. */
function penalty(m) {
  const n = m.length; let p = 0;
  for (const get of [(a, b) => m[a][b], (a, b) => m[b][a]]) for (let a = 0; a < n; a++) {
    let run = 1;
    for (let b = 1; b <= n; b++) { if (b < n && get(a, b) === get(a, b - 1)) run++; else { if (run >= 5) p += run - 2; run = 1; } }
  }
  for (let r = 1; r < n; r++) for (let c = 1; c < n; c++) if (m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) p += 3;
  return p;
}

/** Texte → carrés du QR code : tableau de lignes de true (noir) / false. */
export function qr(text) {
  const bytes = [...new TextEncoder().encode(text)], v = DATA.findIndex((d, i) => i && bytes.length <= d - 2);
  if (v < 1) throw new Error('Texte trop long pour ce QR code');
  const bits = []; const put = (x, n) => { for (let i = n - 1; i >= 0; i--) bits.push(x >> i & 1); };
  put(4, 4); put(bytes.length, 8); for (const b of bytes) put(b, 8);
  put(0, Math.min(4, DATA[v] * 8 - bits.length)); while (bits.length % 8) bits.push(0);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let i = 0; data.length < DATA[v]; i++) data.push(i % 2 ? 17 : 236);
  const stream = [...data, ...correction(data, ECC[v])].flatMap(b => [7, 6, 5, 4, 3, 2, 1, 0].map(i => b >> i & 1));

  const n = 17 + 4 * v, base = Array.from({ length: n }, () => Array(n).fill(null));
  const set = (r, c, on) => { if (r >= 0 && c >= 0 && r < n && c < n) base[r][c] = !!on; };
  for (const [R, C] of [[0, 0], [0, n - 7], [n - 7, 0]]) for (let r = -1; r < 8; r++) for (let c = -1; c < 8; c++) {
    const d = Math.max(Math.abs(r - 3), Math.abs(c - 3)); set(R + r, C + c, d !== 2 && d !== 4);
  }
  if (v > 1) for (let r = -2; r < 3; r++) for (let c = -2; c < 3; c++) set(n - 7 + r, n - 7 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
  for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const format = [];                                                       // 15 cases, en double, qui disent quel masque est utilisé
  for (let i = 0; i < 15; i++) format.push([i < 6 ? [i, 8] : i < 8 ? [i + 1, 8] : i === 8 ? [8, 7] : [8, 14 - i], i < 8 ? [8, n - 1 - i] : [n - 15 + i, 8]]);
  for (const f of format) for (const [r, c] of f) set(r, c, false);
  set(n - 8, 8, true);

  let best = null, low = Infinity;
  for (let k = 0; k < 8; k++) {
    const m = base.map(l => [...l]); let i = 0;
    for (let c = n - 1; c > 0; c -= 2) {
      if (c === 6) c--;
      const up = ((c < 6 ? c + 1 : c) & 2) === (n - 1 & 2 ? 2 : 0);
      for (let s = 0; s < n; s++) for (const x of [c, c - 1]) { const r = up ? n - 1 - s : s; if (m[r][x] === null) m[r][x] = !!((stream[i++] || 0) ^ (MASKS[k](r, x) === 0 ? 1 : 0)); }
    }
    let e = (1 << 3 | k) << 10; for (let b = 14; b >= 10; b--) if (e >> b & 1) e ^= 0x537 << (b - 10);
    const code = ((1 << 3 | k) << 10 | e) ^ 0x5412;
    format.forEach((f, b) => { for (const [r, c] of f) m[r][c] = !!(code >> b & 1); });
    const p = penalty(m); if (p < low) { low = p; best = m; }
  }
  return best;
}
/** QR code en SVG, noir sur blanc avec sa marge (indispensable pour les appareils photo). */
export function qrSvg(text, cls = 'qr') {
  const m = qr(text), n = m.length + 8;
  const d = m.flatMap((l, r) => l.map((on, c) => (on ? `M${c + 4} ${r + 4}h1v1h-1z` : ''))).join('');
  return `<svg class="${cls}" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges" role="img" aria-label="QR code de la télécommande"><path fill="#fff" d="M0 0h${n}v${n}H0z"/><path d="${d}"/></svg>`;
}
