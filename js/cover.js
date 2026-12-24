/* Régie LED — Une vidéo est-elle entièrement cachée par d'autres ? Calcul pur (aucun accès à la page), testé dans tests/cover.test.js.
 * HP à puce Intel, 18/12 : quatre zones remplissaient l'image et deux vidéos plein écran continuaient d'être décodées derrière. */

/** Rectangle réellement peint (pixels de la composition) par un clip dans sa zone : même calcul que drawSource. rect = null : toute
 *  l'image. size = [largeur, hauteur] du contenu rapportées à la zone, off = décalage (en parts de zone, y vers le bas). */
export function paintedBox(rect, comp, size = [1, 1], off = [0, 0]) {
  const z = rect ? { x: rect.x * comp.w, y: rect.y * comp.h, w: rect.w * comp.w, h: rect.h * comp.h } : { x: 0, y: 0, w: comp.w, h: comp.h };
  const side = (p, l, s, o, max) => [Math.max(0, p + l * Math.max(0, 0.5 + o - s / 2)), Math.min(max, p + l * Math.min(1, 0.5 + o + s / 2))];
  const [x0, x1] = side(z.x, z.w, size[0], off[0], comp.w), [y0, y1] = side(z.y, z.h, size[1], off[1], comp.h);
  return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : null;
}

/** `box` est-il recouvert par la réunion des `covers` ? gap = jeu toléré (pixels) de chaque côté : quatre zones de 256 sur 1026 px
 *  laissent une fente de 1 px, pas plus. Sans danger : la vidéo cachée garde sa dernière image, la fente ne devient pas noire. */
export function isCovered(box, covers, gap = 0.5) {
  if (!box || !covers.length) return false;
  const cs = covers.map(([a, b, c, d]) => [a - gap, b - gap, c + gap, d + gap]);
  const cuts = (lo, hi, i) => [lo, ...cs.flatMap(c => [c[i], c[i + 2]]).filter(v => v > lo && v < hi), hi].sort((a, b) => a - b);
  const xs = cuts(box[0], box[2], 0), ys = cuts(box[1], box[3], 1);
  for (let i = 0; i + 1 < xs.length; i++) for (let j = 0; j + 1 < ys.length; j++) {
    const x = (xs[i] + xs[i + 1]) / 2, y = (ys[j] + ys[j + 1]) / 2;
    if (!cs.some(c => x >= c[0] && x <= c[2] && y >= c[1] && y <= c[3])) return false;
  }
  return true;
}

/** Fichier dont l'image ne peut pas être transparente (un PNG, un WebM ou un MOV peuvent laisser voir ce qui est derrière). */
export const opaqueFile = clip => (clip?.type === 'video' && /\.(mp4|m4v)$/i.test(clip.src || '')) || (clip?.type === 'image' && /\.jpe?g$/i.test(clip.src || ''));
