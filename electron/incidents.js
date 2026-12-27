/* Régie LED — arrêts du moteur graphique (processus GPU de Chromium). Calcul pur, testé dans tests/incidents.test.js.
 * Un arrêt isolé se répare seul. S'ils se répètent pendant une utilisation avec le décodage par la carte graphique choisi automatiquement, le
 * lancement SUIVANT décode par le processeur : jamais de changement en plein show, et le menu Affichage garde toujours la priorité. */
export const WINDOW_MS = 10 * 60000, LIMIT = 3;

/** Nouvel arrêt à l'heure `now` ; list = arrêts déjà vus (modifiée). Rend true quand la limite vient d'être atteinte. */
export function gpuStopped(list, now) {
  list.push(now); while (list.length && now - list[0] > WINDOW_MS) list.shift();
  return list.length === LIMIT;
}
/** Le prochain lancement doit-il se passer de la carte graphique ? prudence = { driver } noté au moment des arrêts : un nouveau pilote ou une
 *  nouvelle version de l'application remet le choix automatique. */
export const cautious = (settings, version) => !!settings.gpuPrudence && settings.gpuPrudence.version === version && typeof settings.hwDecode !== 'boolean';
/** La carte s'est arrêtée plusieurs fois alors que le processeur décodait déjà : au lancement suivant, Chromium peut passer au dessin logiciel. */
export const lastResort = (settings, version) => settings.gpuSecours === version;
