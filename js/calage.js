/* Régie LED — la même vidéo, au même endroit sur toutes les sorties. Chaque sortie a ses propres lecteurs. Une vidéo ouverte en cours de route est placée à
 * l'heure de son ouverture : si elle met ensuite une à deux secondes à se charger (4K, puce occupée), elle garde ce retard jusqu'au bout (HP, 25 et 26/12 : deux
 * sorties décalées de 0,8 à 1,9 s). La sortie principale annonce où en sont ses vidéos ; les autres se recalent sur elle. La principale ne bouge jamais : c'est
 * elle qui a le son. Calcul pur, testé dans tests/calage.test.js. */
export const EVERY_MS = 500, VISIBLE = 0.25, CLOSE = 0.05, TIMES = 2, FASTER = 0.3, LOST_MS = 3000, FAR = 3, JUMP_MS = 60000;

/** Retard (secondes de film) d'une vidéo sur sa position idéale : 0 = pile à l'heure du lancement. Ne dépend pas de l'instant de la mesure. */
export const lagOf = ({ t0, at, a, rate }, now) => (now - t0) / 1000 * rate - (at - a);
/** De combien avancer (ou reculer, négatif) pour avoir le retard `ref`. len = durée de la boucle, Infinity si la vidéo ne boucle pas : le plus court des deux sens. */
export function shift(lag, ref, len) {
  const d = lag - ref; if (!isFinite(d)) return 0; if (!isFinite(len) || len <= 0) return d;
  const m = ((d % len) + len) % len; return m > len / 2 ? m - len : m;
}

/** Avance (ms) à prendre à l'ouverture d'une vidéo en cours de route : le temps de chargement déjà vu sur cette sortie, avec une marge.
 *  slow (Windows, décodage par la carte) : jamais moins de 700. Partie après 300, elle calait aussitôt et gardait jusqu'à 0,59 s de retard, alors que son image
 *  était chargée depuis longtemps ; à partir de 700, 0,17 s au pire (HP, quatre sorties, 26/12).
 *  loaded (dessin déjà allégé : puce pleine) : jamais moins de 1200. Avec un antivirus ou une mise à jour à côté, 700 ne suffisait plus : écart de plus de 0,25 s 8 fois sur 20
 *  (1,4 s au pire) contre 2 fois sur 20 (0,29 s au pire). */
export const meetIn = (loadMs, slow, loaded = false) => Math.round(Math.min(2000, Math.max(slow ? (loaded ? 1200 : 700) : 300, loadMs ? loadMs * 1.25 : slow ? 1200 : 300)));

/** À l'heure du départ : faut-il attendre encore (s de film) parce que la principale a pris du retard entre-temps ? used = retard prévu à la mise en place, lag = son retard
 *  maintenant, len = durée de la boucle, already = déjà attendu en plus. Au-delà de MORE_MAX en tout, on part : le rattrapage finira. Relevé du HP chargé (26/12) : la principale
 *  calait 0,5 à 1,3 s juste après une colonne, l'autre sortie partait à l'heure prévue, donc en avance, et mettait trois secondes à ralentir. */
export const MORE_MAX = 2;
export function waitMore(used, lag, len, already = 0) { const d = Number.isFinite(lag) ? shift(lag, used, len) : 0; return d > CLOSE && already < MORE_MAX ? Math.min(d, MORE_MAX - already) : 0; }

/** Vidéo en boucle dont le rendez-vous tombe juste avant la fin : on vise le début de la boucle suivante, atteint un peu plus tard. Placée sur sa dernière image, elle devait
 *  aussitôt revenir au début et perdait une demi-seconde (HP, 26/12). el = position visée (s de film), len = durée de la boucle.
 *  room = ce qu'il doit rester avant la fin, en secondes de film (le retour au début coûte du temps réel : à multiplier par la vitesse) : 1 s quand la puce est déjà pleine, le retour au début y coûte une à deux secondes à ce moment-là (écart de 1 à 1,2 s entre sorties). Rend ce qu'il faut attendre en plus (s de film). */
export const pastEnd = (el, len, room = 0.4) => { const left = len - el % len; return len > 1 && left < Math.min(room, len / 3) ? left : 0; };

/** Suivi d'une vidéo d'une sortie secondaire. Elle rejoint la principale en jouant un peu plus vite ou plus lentement, sans sauter (sauf au-delà de FAR secondes, une fois par minute au plus : la rejoindre
 *  en douceur prendrait trop longtemps) : un saut vide le
 *  décodeur, coûte une à deux secondes sur une puce débordée et relançait le décalage (HP, 26/12 : trois sauts de suite, +3,3 s, 3 essais ratés sur 10). */
export class Calage {
  constructor() { this.seen = 0; this.factor = 1; this.at = 0; this.jump = 0; this.jumpAt = -Infinity; }
  /** À chaque annonce de la principale. moving = la vidéo cale ou se déplace. Rend le facteur de vitesse à appliquer (1 = vitesse normale). */
  step(now, d, moving, rate = 1) {
    this.at = now; if (moving) return this.factor; const seen = VISIBLE * Math.max(1, rate), on = this.factor !== 1;      // en vitesse 4×, 0,25 s de film ne se voit pas
    if (Math.abs(d) <= (on ? CLOSE * Math.max(1, rate) : seen)) { this.seen = 0; return this.factor = 1; }
    if (!on && ++this.seen < TIMES && !(Math.abs(d) > Math.max(1, rate) && Math.abs(d) <= FAR * Math.max(1, rate))) return 1;      // au-delà d'une seconde, pas de doute : on part tout de suite (HP, 26/12 : 5 rattrapages sur 12 finissaient un peu après 8 s)
    if (Math.abs(d) > FAR * Math.max(1, rate) && now - this.jumpAt > JUMP_MS) { this.jumpAt = now; this.jump = d; this.seen = 0; return this.factor = 1; }
    return this.factor = 1 + Math.sign(d) * Math.min(FASTER, Math.max(0.06, Math.abs(d) / Math.max(1, rate)));
  }
  /** Plus d'annonce (principale fermée, vidéo qui cale là-bas) : vitesse normale. */
  idle(now) { if (this.factor !== 1 && now - this.at > LOST_MS) { this.factor = 1; this.seen = 0; } return this.factor; }
}
