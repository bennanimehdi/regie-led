/* Régie LED — réaction aux changements d'écran (sans Electron : testé dans tests/ecrans.test.js).
 * 18/12 : sur Mac avec une télé HAIER, le plein écran de la sortie changeait la « zone utile » de l'écran (barre des menus),
 * macOS l'annonçait, la régie recalait la sortie en refaisant le plein écran, qui en annonçait deux autres… : des milliers de
 * recalages par seconde, régie figée. Seuls la taille et la mise à l'échelle comptent, et un seul recalage par écran. */

/** Le changement annoncé concerne-t-il la taille de la sortie ? (« workArea » = barre des menus, Dock, barre des tâches : non) */
export const metricsMatter = (changed = []) => changed.some(c => c === 'bounds' || c === 'scaleFactor');
/** Deux rectangles identiques (la sortie a déjà la taille de son écran : rien à refaire). */
export const sameRect = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** Rend la fonction à brancher sur screen.on('display-metrics-changed') : attend le calme (delay ms) puis run(displayId), une fois. */
export function refitScheduler(run, delay = 400, timer = { set: setTimeout, clear: clearTimeout }) {
  const pending = new Map();
  return (displayId, changed) => {
    if (!metricsMatter(changed)) return false;
    timer.clear(pending.get(displayId));
    pending.set(displayId, timer.set(() => { pending.delete(displayId); run(displayId); }, delay));
    return true;
  };
}

/** Sorties dont l'écran (télé, processeur LED) a disparu : { sortie: nom de l'écran }. seen (Map) retient le dernier écran externe de chaque
 *  sortie ; outs = [[sortie, écran où elle est]]. Déplacée à la main sur l'écran de la régie (son ancien écran existe encore) : pas perdue. */
export function lostScreens(seen, outs, displays, regieId) {
  const lost = {};
  for (const id of [...seen.keys()]) if (!outs.some(([o]) => o === id)) seen.delete(id);
  for (const [id, on] of outs) {
    if (on && on.id !== regieId) { seen.set(id, { id: on.id, label: on.label || 'écran externe' }); continue; }
    const was = seen.get(id); if (!was) continue;
    if (displays.some(d => d.id === was.id)) seen.delete(id); else lost[id] = was.label;
  }
  return lost;
}
