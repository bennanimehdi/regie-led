/* Régie LED — image de secours de la sortie. Quand le moteur graphique s'arrête, le mur passerait au noir le temps que tout soit reconstruit
 * (une à deux secondes). La sortie garde donc une photo récente d'elle-même, hors de la carte graphique (pixels en mémoire, relus dans un fil
 * séparé), et la montre pendant la reconstruction. Jamais une image que l'opérateur a retirée entre-temps : voir usable(). */
export const RELIEF_EVERY = 2000, RELIEF_W = 1280, RELIEF_MAX_AGE = 15000, RELIEF_HOLD = 6000;

/** Photo encore bonne à montrer ? sig = ce qui était demandé au mur (clips lancés, noir) au moment de la photo. */
export const usable = (shot, sig, dark, now) => !!shot && !dark && shot.sig === sig && now - shot.at <= RELIEF_MAX_AGE;

export class Relief {
  constructor(canvas) { this.canvas = canvas; this.at = 0; this.busy = 0; this.shot = null; this.el = null; this.worker = null; this.off = false; }
  /** Juste après le dessin d'une image (le canvas WebGL est vidé ensuite). */
  tick(now, sig) {
    if (this.off || now - this.at < RELIEF_EVERY || (this.busy && now - this.busy < 10000)) return;
    this.at = this.busy = now;
    try {
      if (!this.worker) {
        this.worker = new Worker(new URL('./relief-worker.js', import.meta.url));
        this.worker.onerror = () => { this.off = true; };
        this.worker.onmessage = e => { this.busy = 0; if (e.data?.image) this.shot = e.data; };
      }
      const c = this.canvas, k = Math.min(1, RELIEF_W / c.width), at = now;
      createImageBitmap(c, { resizeWidth: Math.max(2, Math.round(c.width * k)), resizeHeight: Math.max(2, Math.round(c.height * k)), resizeQuality: 'low' })
        .then(b => this.worker.postMessage({ b, at, sig }, [b])).catch(() => { this.busy = 0; });
    } catch { this.off = true; }
  }
  /** Contexte perdu : la photo passe devant le canvas. */
  show(sig, dark, now) {
    if (!usable(this.shot, sig, dark, now)) return false;
    this.hide(); this.since = now; this.sig = sig;
    const { image } = this.shot;
    this.el = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height, id: 'relief' });
    this.el.getContext('2d', { alpha: false, willReadFrequently: true }).putImageData(image, 0, 0);         // sans la carte graphique, qui vient de s'arrêter
    const r = this.canvas.getBoundingClientRect();
    Object.assign(this.el.style, { position: 'fixed', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', objectFit: getComputedStyle(this.canvas).objectFit, pointerEvents: 'none', zIndex: 5 });
    document.body.append(this.el); return true;
  }
  /** À chaque image pendant le secours : retirée dès que le vrai rendu est prêt, que la demande change, ou au bout de RELIEF_HOLD. */
  watch(sig, dark, ready, now) { if (this.el && (ready || dark || sig !== this.sig || now - this.since > RELIEF_HOLD)) this.hide(); }
  hide() { this.el?.remove(); this.el = null; }
}
