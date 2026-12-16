/* Régie LED — témoin de la sortie, pour le bouton « ⚑ Problème ».
 * Filmer en permanence chargerait l'ordinateur et pourrait créer lui-même des saccades. La sortie garde donc seulement de petites
 * images des 10 dernières secondes (2 par seconde, en mémoire, jamais compressées ni écrites tant qu'on n'appuie pas), et ne filme
 * qu'APRÈS l'appui, quelques secondes, en petit format. */
const EVERY = 500, KEEP = 20, PHOTO_W = 480, VIDEO_W = 640, VIDEO_FPS = 15;
const toBlob = cv => new Promise(r => cv.toBlob(r, 'image/jpeg', 0.8));
/** Même image, fabriquée tout de suite : toBlob attend que la fenêtre soit tranquille, ce qui n'arrive jamais sur une sortie qui rame. */
const blobNow = cv => { const b = atob(cv.toDataURL('image/jpeg', 0.8).split(',')[1]), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return new Blob([u], { type: 'image/jpeg' }); };
const pause = ms => new Promise(r => setTimeout(r, ms));

export class Witness {
  constructor() { this.ring = []; this.at = 0; this.busy = false; this.rec = null; }
  /** À appeler juste après le dessin de chaque image (le canvas WebGL est vidé ensuite). */
  tick(canvas, now) {
    if (!this.busy && now - this.at >= EVERY) {
      this.at = now;
      const s = this.ring.length < KEEP ? { cv: document.createElement('canvas') } : this.ring.shift();
      this.copy(canvas, s.cv, PHOTO_W); s.t = now; this.ring.push(s);
    }
    const r = this.rec;
    if (r && now - r.at >= 1000 / VIDEO_FPS - 2) { r.at = now; this.copy(canvas, r.cv, VIDEO_W); }
  }
  copy(src, cv, w) {
    const k = Math.min(1, w / src.width), W = Math.max(2, Math.round(src.width * k / 2) * 2), H = Math.max(2, Math.round(src.height * k / 2) * 2);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    cv.getContext('2d', { alpha: false }).drawImage(src, 0, 0, W, H);
  }
  /** Photos des 10 dernières secondes, de la plus récente à la plus ancienne : send({ avant: dixièmes de seconde avant l'appui, blob }).
   *  Une à la fois, pour ne pas gêner le mur. Sortie qui rame (une photo a pris plus de 250 ms) : les autres sont faites d'un coup. */
  async photos(send) {
    if (this.busy) return;
    this.busy = true; const t = performance.now(); let slow = false;
    try {
      for (const s of [...this.ring].reverse()) {
        const t0 = performance.now(), blob = (!slow && await Promise.race([toBlob(s.cv), pause(250)])) || blobNow(s.cv);
        send({ avant: Math.max(0, Math.round((t - s.t) / 100)), blob });
        slow ||= performance.now() - t0 > 250; if (!slow) await pause(30);
      }
    } finally { this.busy = false; }
  }
  /** Filme la sortie pendant `secs` secondes. null si c'est impossible ici. */
  async film(secs) {
    if (this.rec || typeof MediaRecorder === 'undefined') return null;
    const type = ['video/webm;codecs=vp8', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t));
    if (!type) return null;
    const cv = document.createElement('canvas'); cv.width = VIDEO_W; cv.height = 360;
    this.rec = { cv, at: 0 }; let stream;
    try {
      for (let i = 0; i < 20 && !this.rec.at; i++) await pause(50);          // première image dessinée : taille définitive
      stream = cv.captureStream(VIDEO_FPS);
      const mr = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 1_500_000 }), parts = [];
      mr.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
      const end = new Promise((ok, ko) => { mr.onstop = ok; mr.onerror = e => ko(e.error || new Error('enregistrement impossible')); });
      mr.start(1000); await pause(secs * 1000);
      if (mr.state !== 'inactive') mr.stop();
      await end;
      return parts.length ? new Blob(parts, { type: 'video/webm' }) : null;
    } catch { return null; } finally { this.rec = null; stream?.getTracks().forEach(t => t.stop()); }
  }
}
