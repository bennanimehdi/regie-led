/* Régie LED — miroir de la sortie : une petite copie de l'image du mur, envoyée à la régie pour ses aperçus.
 *
 * Sans lui, la régie décode une deuxième fois chaque vidéo pour l'écran « Sortie ». Mesuré avec six 4K différentes (M3 Max) : la
 * carte décode au plus ~330 images 4K par seconde, et le mur n'en recevait plus que 22 par seconde et par vidéo au lieu de 55.
 * Relire l'image ici (readPixels, tampon WebGL, VideoFrame) bloquait la sortie 30 ms à chaque fois : la carte graphique doit finir
 * tout ce qu'elle a en attente. La petite image part donc dans un fil séparé (mirror-worker.js), qui attend à la place de la
 * sortie (0,1 ms mesuré) ; et seulement quand la régie la demande. */
/* MIRROR_FRESH : durée de vie d'une copie. Une sortie qui rame en envoie peu : si la régie reprenait aussitôt ses propres vidéos, elle
 * chargerait l'ordinateur au pire moment. Sortie fermée : reprise immédiate (ecoStep). */
export const MIRROR_W = 640, MIRROR_EVERY = 80, MIRROR_FRESH = 5000, MIRROR_CHANNEL = 'regie-led-miroir', MIRROR_PX = 640 * 400,
  MIRROR_ASK = 'regie-led-miroir-demande';      // demandes à part : sur le même canal, la sortie recevait aussi ses propres images

/** Pixels de vidéo à partir desquels les aperçus ne redécodent plus : environ une 4K et demie (ou six 1080p). */
export const ECO_PX = 12e6, ECO_HOLD = 60000;
/** Les aperçus doivent-ils suivre le miroir ? st = { since } gardé par l'appelant ; reste actif une minute après la dernière scène lourde. */
export function ecoStep(st, { open, px, weak = false }, now) {
  if (!open) { st.since = 0; st.heavy = false; return false; }
  if (px >= ECO_PX) st.since = now;
  st.heavy = !!st.since && now - st.since < ECO_HOLD;                             // vraie scène lourde (sert aussi à figer Préparation)
  return weak || st.heavy;                            // weak = PC Windows qui décode par sa carte : une seule lecture de chaque vidéo, celle du mur
}

export class Mirror {
  constructor(eng) { this.eng = eng; this.until = 0; this.at = 0; this.busy = 0; this.worker = null; this.cv = null; }
  /** La régie demande l'image : valable 3 s (régie fermée → plus rien ne tourne). */
  ask(now) { this.until = now + 3000; }
  /** Avant le dessin final de chaque image : la composition, en petit, dans un coin du canvas (recouvert juste après par present()). */
  tick(now) {
    if (now > this.until || this.off || now - this.at < MIRROR_EVERY || (this.busy && now - this.busy < 2000) || !this.eng.compT) return;
    const { eng } = this, k = Math.min(1, MIRROR_W / eng.cw, Math.sqrt(MIRROR_PX / (eng.cw * eng.ch)), eng.canvas.width / eng.cw, eng.canvas.height / eng.ch), w = Math.max(2, Math.round(eng.cw * k)), h = Math.max(2, Math.round(eng.ch * k));
    this.at = this.busy = now;
    try {
      if (!this.worker) {
        this.worker = new Worker(new URL('./mirror-worker.js', import.meta.url));
        this.worker.onmessage = () => { this.busy = 0; }; this.worker.onerror = () => { this.off = true; };
        this.cv = document.createElement('canvas');
      }
      const cv = this.cv; if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      eng.smallComp(w, h);
      cv.getContext('2d', { alpha: false }).drawImage(eng.canvas, 0, 0, w, h, 0, 0, w, h);
      createImageBitmap(cv).then(b => this.worker.postMessage(b, [b])).catch(() => { this.busy = 0; });
    } catch { this.off = true; }                                  // impossible ici : la régie revient d'elle-même à son propre calcul
  }
}
