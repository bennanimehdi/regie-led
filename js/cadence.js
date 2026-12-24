/* Régie LED — cadence de dessin d'une sortie. Normalement : à chaque rafraîchissement de l'écran (60 fois par seconde).
 *
 * Windows + puce Intel + vidéos décodées par la carte graphique : quand plusieurs fenêtres dessinent 60 fois par seconde, le dessin
 * occupe toute la file de travail de la puce et le décodeur n'a plus son tour. Les vidéos se figent toutes ensemble, dans toutes les
 * fenêtres, alors que leurs données sont là et que la sortie affiche toujours « 60 i/s » (HP Iris Xe, 24/12, avec quatre versions
 * d'Electron et deux pilotes). À 30 dessins par seconde, elles restent toutes fluides. Donc, sur ces ordinateurs seulement :
 *  - deux vidéos qui jouent, ou deux sorties ouvertes et une vidéo : 30 tout de suite, sans attendre le gel (vrais clips sur la télé :
 *    27 vidéos figées sur 33 sans allègement) ;
 *  - une seule vidéo sur une seule sortie : 60, et 30 dès qu'elle se fige avec des données en réserve, ou au premier fondu d'une vidéo
 *    à l'autre (les deux jouent alors ensemble).
 * Limite connue : chaque sortie ne regarde que ses propres vidéos. Une sortie sans vidéo (retour) reste à 60 et peut figer les autres.
 * Retour à 60 seulement quand plus aucune vidéo ne joue depuis 10 s : jamais en pleine lecture, le gel reviendrait. */
export const FROZEN_MS = 400, REST_MS = 10000, OTHER_MS = 3000, BACK_MS = 2500;
const MIN_GAP = 29;                                   // ms entre deux dessins allégés : une image sur deux à 60 Hz

/** Ordinateur concerné ? renderer = nom donné par WebGL ; desktop = window.regieDesktop (absent dans un navigateur). */
export const atRisk = (renderer, desktop) => /Intel/i.test(renderer || '') && /Direct3D|D3D11/i.test(renderer || '') && desktop?.hwDecode !== false;
/** Dessins par seconde attendus en cadence allégée sur un écran de `hz` : 30 à 60 Hz, 25 à 50 Hz. Fréquence inconnue (0) : 25, le plus bas des cas
 *  courants, pour ne pas alerter à tort. */
export const slowRate = hz => (hz >= 20 ? hz / Math.ceil(MIN_GAP * hz / 1000) : 25);
/** Écart (ms) à partir duquel une image est en retard ; med = écart habituel. Allégé, un seul rafraîchissement manqué (50 ms au lieu de 33)
 *  se voit : le seuil est plus serré. */
export const lateAfter = (med, slow) => Math.max(28, med * (slow ? 1.4 : 1.7));

export class Cadence {
  constructor(risk) { this.risk = !!risk; this.slow = false; this.last = 0; this.others = new Map(); this.seen = new Map(); this.playedAt = 0; this.backAt = -Infinity; }
  /** Une autre sortie vient de donner de ses nouvelles (statut de chaque seconde) ou de se fermer. */
  other(id, now) { if (now == null) this.others.delete(id); else this.others.set(id, now); }
  /** À appeler plusieurs fois par seconde. videos = [{ id, frames, playing, starved }] ; starved = attend une image alors que ses données
   *  sont chargées. Rend la raison d'un changement de cadence, sinon null. */
  watch(now, videos) {
    if (!this.risk) return null;
    const seen = new Map(); let frozen = false;
    for (const v of videos) {
      const was = this.seen.get(v.id), same = was && was.frames === v.frames && v.playing && v.starved;
      const at = same ? was.at : now; seen.set(v.id, { frames: v.frames, at });
      if (now - at >= FROZEN_MS) frozen = true;
    }
    this.seen = seen;
    const playing = videos.filter(v => v.playing).length; if (playing) this.playedAt = now;
    if (this.slow) { if (now - this.playedAt < REST_MS) return null; this.slow = false; this.backAt = now; return 'plus de vidéo'; }
    if (!playing) return null;
    const why = frozen ? 'vidéo figée' : [...this.others.values()].some(t => now - t < OTHER_MS) ? 'plusieurs sorties' : playing > 1 ? 'plusieurs vidéos' : null;
    if (why) this.slow = true;
    return why;
  }
  /** Rythme allégé à annoncer à la Santé : encore un peu après le retour à 60, le temps que la moyenne d'images/s remonte. */
  announced(now) { return this.slow || now - this.backAt < BACK_MS; }
  /** Faut-il dessiner à ce rafraîchissement ? ts = heure de l'image donnée par le navigateur. */
  due(ts) { if (this.slow && ts - this.last < MIN_GAP && ts >= this.last) return false; this.last = ts; return true; }
}
