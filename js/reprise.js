/* Régie LED — reprise d'une vidéo en erreur et limites sur les vidéos gardées ouvertes. Calcul pur, testé dans tests/reprise.test.js.
 * Quand le moteur graphique s'arrête, les lecteurs vidéo tombent en erreur et le navigateur ne les relance jamais : l'écran restait noir jusqu'à
 * ce que l'opérateur ferme et rouvre la sortie (HP et Lenovo, 25/12 : 6 vidéos sur 6 perdues, même en recliquant la colonne). */
export const DELAYS = [150, 600, 1500, 4000, 10000, 30000], HEALTHY_MS = 8000;

export class Reprise {
  constructor() { this.m = new Map(); }
  /** Cette vidéo vient de tomber en erreur (à appeler autant de fois qu'on veut pour la même panne). */
  fail(key, now) {
    const x = this.m.get(key) || { n: 0, at: 0, wait: false };
    if (!x.wait) { x.at = now + DELAYS[Math.min(x.n, DELAYS.length - 1)]; x.n++; x.wait = true; x.okAt = 0; this.m.set(key, x); }
    return x;
  }
  /** Est-ce le moment de la rouvrir ? De plus en plus espacé : un fichier vraiment illisible ne doit pas charger l'ordinateur. */
  due(key, now) { const x = this.m.get(key); return !!x?.wait && now >= x.at; }
  opened(key) { const x = this.m.get(key); if (x) x.wait = false; }
  /** Elle joue de nouveau : oubliée après quelques secondes sans erreur. */
  plays(key, now) { const x = this.m.get(key); if (!x || x.wait) return; x.okAt ||= now; if (now - x.okAt > HEALTHY_MS) this.m.delete(key); }
  /** Nombre d'échecs de suite. */
  tries(key) { return this.m.get(key)?.n || 0; }
  get size() { return this.m.size; }
}

/** Vidéos ouvertes qui ne servent plus : lesquelles fermer maintenant ? Chacune garde un décodeur et ses images dans la carte graphique. Une seule
 *  génération est gardée (retour immédiat sur la colonne précédente) ; en enchaînant les colonnes toutes les 300 ms, il en restait 36 pour 6 utiles.
 *  idle = [{ id, used, ready }] ; active = vidéos à l'antenne (0 = ne garder que ce qui vient de s'arrêter). Rend les identifiants à fermer. */
export function toClose(idle, active, now, keepMs = 1500) {
  const out = [], keep = [];
  for (const x of idle) (now - x.used > keepMs || (!x.ready && now - x.used > 100) ? out : keep).push(x);
  keep.sort((a, b) => b.used - a.used);
  return [...out, ...(active ? keep.slice(Math.max(2, active)) : [])].map(x => x.id);
}
