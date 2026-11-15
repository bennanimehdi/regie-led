/* Régie LED — aperçu animé d'un « effet lumière » sur un petit canevas 2D (fenêtre de choix des effets).
 * Quatre écrans posés côte à côte, une fausse vidéo dessous (dégradé qui bouge) pour voir les effets « sur l'image ».
 * Les valeurs viennent de lightState (js/lightfx.js), comme pour la vraie sortie : seul le dessin est simplifié. */
import { lightState, LFX_SPATIAL } from './lightfx.js';

const W = 260, H = 120, ZONES = [0, 1, 2, 3].map(i => ({ id: 'p' + i, src: { x: 10 + i * 61, y: 22, w: 55, h: 76 } }));
const rgbStr = (c, a = 1) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${a})`;

/** Masque 0..1 d'un effet « dans l'écran » à la position u (0..1 dans le sens choisi) — même règle que FRAG_LIGHT. */
function mask1d(sk, u, ph, c) {
  const w = Math.min(1, Math.max(0.02, +c.lfxWidth || 0.2)), tri = 1 - Math.abs(2 * ph - 1);
  if (sk === 1) { const x = ph * (1 + 2 * w) - w; return Math.abs(u - x) < w / 2 ? 1 : 0; }
  if (sk === 2) { const f = ph * 2; return f < 1 ? (u < f ? 1 : 0) : (u > f - 1 ? 1 : 0); }
  if (sk === 3) { const n = 2 + Math.round((+c.lfxDensity || 0) * 14), v = u * n - ph; return v - Math.floor(v) >= 0.5 ? 1 : 0; }
  if (sk === 5) return Math.abs(u - 0.5) * 2 < tri ? 1 : 0;
  return 1;
}

/**
 * Lance l'aperçu de `clip` dans `canvas`. bpm : tempo du show. Renvoie une fonction qui arrête l'animation.
 */
export function startLightPreview(canvas, clip, bpm = 120) {
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d'), t0 = performance.now(), comp = { w: W, h: H };
  const mode = clip.lfx === 'blackout' ? 'image' : clip.lfxMode, sk = LFX_SPATIAL[clip.lfx] || 0;
  // couvre une partie de l'écran avec l'intensité I : image → noir (1 − I) ; couleur → couleur (I) ; fond noir → couleur × I
  const paint = (I, col, draw) => {
    if (mode === 'image') { ctx.fillStyle = `rgba(0,0,0,${1 - I})`; draw(); return; }
    if (mode === 'solo') { ctx.fillStyle = '#000'; draw(); }
    ctx.fillStyle = rgbStr(col, I); draw();
  };
  let raf = 0;
  const frame = now => {
    const t = (now - t0) / 1000, beat = t * bpm / 60;
    ctx.fillStyle = '#07080b'; ctx.fillRect(0, 0, W, H);
    const st = lightState(clip, ZONES, comp, { beat, t });
    ZONES.forEach((z, i) => {
      const { x, y, w, h } = z.src, s = st[i];
      const g = ctx.createLinearGradient(x, y, x + w, y + h), k = (t * 0.15 + i * 0.13) % 1;   // fausse vidéo
      g.addColorStop(0, `hsl(${(k * 360 + 200) % 360},70%,45%)`); g.addColorStop(1, `hsl(${(k * 360 + 300) % 360},80%,30%)`);
      ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
      if (!sk) paint(s.I, s.rgb, () => ctx.fillRect(x, y, w, h));
      else if (sk === 4) {                                                       // iris : cercle centré, rayon = triangle × demi-diagonale
        const r = (1 - Math.abs(2 * s.ph - 1)) * Math.hypot(w, h) / 2, cx = x + w / 2, cy = y + h / 2;
        ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
        paint(0, s.rgb, () => { ctx.beginPath(); ctx.rect(x, y, w, h); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill('evenodd'); });
        paint(s.I, s.rgb, () => { ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill(); });
        ctx.restore();
      } else {                                                                   // bandes : 48 tranches dans le sens choisi
        const N = 48, dir = clip.lfxDir || 'h', vert = dir[0] === 'v', rev = dir.endsWith('2');
        for (let j = 0; j < N; j++) {
          const u0 = (j + 0.5) / N, u = rev ? 1 - u0 : u0, m = mask1d(sk, u, s.ph, clip);
          paint(s.I * m, s.rgb, () => (vert ? ctx.fillRect(x, y + h * j / N, w, h / N + 0.5) : ctx.fillRect(x + w * j / N, y, w / N + 0.5, h)));
        }
      }
      ctx.strokeStyle = 'rgba(255,255,255,.18)'; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    });
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return () => cancelAnimationFrame(raf);
}
