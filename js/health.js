/* Régie LED — Santé d'une fenêtre de sortie et de l'ordinateur : des mesures d'une seconde à « fluide / à surveiller / risque de
 * coupure », avec la raison en clair. Calcul pur (aucun accès à la page), essayé dans tests/health.test.js, y compris en rejouant
 * un vrai journal. Deux règles : ne rien annoncer qui ne se voie pas sur le mur, et ne jamais accuser sans preuve. */

import { slowRate } from './cadence.js';

export const OPENING = 5;                     // secondes ignorées à l'ouverture d'une sortie : toujours hachées
const RANK = { ok: 0, warn: 1, bad: 2 };
export const newHealth = () => ({ hist: [], last: [], n: 0 });

/** Images perdues par seconde qui comptent vraiment. Une vidéo accélérée ou ralentie n'y entre pas : à 2×, le lecteur saute lui-même
 *  des images, même sur un ordinateur au repos. Ancienne sortie sans détail par vidéo : le total. */
export function realDrops(h) { return h.lost ?? h.dropped ?? 0; }
/** Part des images de vidéo perdues (0..1) : 12 perdues sur 360 ne se voient pas, 12 sur 30 oui. */
export function dropShare(h) {
  const d = realDrops(h); if (!d) return 0;
  const shown = (h.vids || []).reduce((a, v) => a + ((v.rate ?? 1) <= 1 || v.bad ? v.fps || 0 : 0), 0);
  return d / Math.max(d, shown || 30 * Math.max(1, h.videos || 1));
}
export function dropLevel(h) {
  // La pire vidéo compte autant que l'ensemble : un seul écran qui saccade parmi dix se voit.
  const worst = Math.max(0, ...(h.vids || []).filter(v => v.bad && v.drop >= 2).map(v => v.drop / Math.max(v.drop, v.fps || 0)));
  const big = (h.vids || []).some(v => v.bad && v.drop >= 8 && v.drop / Math.max(v.drop, v.fps || 0) >= 0.3), d = realDrops(h), p = dropShare(h);
  return (d >= 10 && p >= 0.1) || big ? 'bad' : (d >= 2 && p >= 0.03) || worst >= 0.1 ? 'warn' : 'ok';
}

/** Une seconde de mesure d'une sortie → { lvl, why, ref }. st = newHealth() de cette sortie ; hz = fréquence de l'écran (0 = inconnue). */
export function outHealth(st, { fps = 0, h = {}, hz = 0, hwDecode = true, hwDecodeBest = false }) {
  // Dessin allégé exprès (cadence.js) : 30 images/s est alors le rythme voulu, pas un ralentissement (ref sert aussi à la marge).
  const slow = h.allege ? Math.min(60, slowRate(hz, h.profond)) : 0;
  // Fichier que cet ordinateur ne sait pas lire : à dire tout de suite, le clip demandé n'est pas sur le mur.
  if (h.illisibles?.length) { st.n++; return { lvl: 'bad', ref: slow || 60, why: [`${h.illisibles.map(x => `« ${x} »`).join(', ')} : fichier illisible sur cet ordinateur, le clip n'est pas sur le mur`] }; }
  if (h.hidden) { st.last = []; st.n = 0; return { lvl: 'warn', why: ['fenêtre cachée ou réduite : l\'ordinateur la ralentit'], ref: 60 }; }
  if (++st.n <= OPENING) return { lvl: 'ok', why: ['ouverture : mesure en cours'], ref: slow || 60, opening: true };
  st.hist.push(fps); if (st.hist.length > 300) st.hist.shift();
  // Fréquence attendue : celle de l'écran, jamais plus de 60 (un Mac à 120 Hz qui passe à 80 images/s reste fluide sur le mur).
  const seen = [...st.hist].sort((a, b) => a - b)[Math.floor(st.hist.length * 0.9)] || 60;
  // Fréquence inconnue (navigateur) : d'après les mesures. Connue : jamais d'après elles, sinon un PC bloqué à 30 depuis l'ouverture paraît fluide.
  const ref = slow || Math.min(60, hz >= 20 ? hz : Math.max(30, seen)), why = [];
  let now = 'ok';
  const up = (l, msg) => { why.push(msg); if (RANK[l] > RANK[now]) now = l; };
  if (fps < ref * 0.6) up('bad', `${fps} images/s au lieu de ${Math.round(ref)}`); else if (fps < ref * 0.85) up('warn', `${fps} images/s au lieu de ${Math.round(ref)}`);
  if (h.late >= 6) up('bad', `${h.late} saccades par seconde`); else if (h.late >= 2) up('warn', `${h.late} saccades par seconde`);
  const dl = dropLevel(h);
  if (dl !== 'ok') up(dl, `${realDrops(h)} images de vidéo perdues par seconde`);
  if (h.stuck?.length) up(st.stuck ? 'bad' : 'warn', `vidéo bloquée, elle attend ses images : ${h.stuck.map(x => `« ${x} »`).join(', ')}`);
  st.stuck = !!h.stuck?.length;
  // Une seule mauvaise seconde (lancement d'un clip, changement de scène) : à surveiller ; « risque de coupure » s'il y en a deux sur trois.
  st.last.push(now); if (st.last.length > 3) st.last.shift();
  let lvl = now === 'bad' && st.last.filter(x => x === 'bad').length < 2 ? 'warn' : now;
  if (lvl !== 'ok') {
    if (!h.videos && dl === 'ok' && !h.stuck?.length) why.push('aucune vidéo ne joue : le décodage des vidéos n\'y est pour rien');
    // Conseillé seulement là où c'est le choix automatique (electron/decodage.js), et jamais après des arrêts répétés de la carte.
    else if (hwDecode === false && hwDecodeBest && (dl !== 'ok' || fps < ref * 0.85)) why.push('vidéos décodées par le processeur : essaie le menu Affichage → « Décoder les vidéos avec la carte graphique »');
    if (h.heavy?.length) why.push('vidéo plus grande que du 1080p : ' + h.heavy.join(', '));
  }
  // Dernier recours du réglage fluide (cadence.js) : ce n'est pas un rythme normal, il faut le dire et dire quoi faire.
  if (h.sature && !h.calme) { if (lvl === 'ok') lvl = 'warn'; why.push(`trop de vidéos en même temps pour la puce graphique : sorties ralenties à ${h.profond ? 15 : 30} images/s pour éviter un arrêt. Ferme une sortie qui montre tout le mur, ou mets moins de vidéos dans la colonne`); }
  if (hz >= 20 && hz < 50) { if (lvl === 'ok') lvl = 'warn'; why.push(`écran de sortie réglé à ${Math.round(hz)} Hz : passe-le à 60 Hz (Windows : Paramètres → Affichage → Affichage avancé)`); }
  const fast = [...new Set((h.vids || []).filter(v => (v.rate ?? 1) > 1 && v.drop > 0 && !v.bad).map(v => `« ${v.name} » (${String(v.rate).replace('.', ',')}×)`))];
  const info = [...(fast.length ? [`vidéo accélérée : ${fast.join(', ')} saute quelques images, c'est normal et sans danger pour le reste`] : []),
    ...(h.calme ? ['écran retour sans vidéo : 15 images/s lui suffisent, la puce garde sa place pour le mur'] : h.allege && !h.sature ? [`dessin allégé exprès (${fps} images/s) : la puce Intel garde la place de décoder les vidéos`] : [])];
  return { lvl, why, ref, ...(info.length ? { info: info.join(' · ') } : {}) };
}

/** Mémoire à ne pas dépasser (Mo), selon l'ordinateur : 8 Go utilisés sont graves sur un PC de 16 Go, pas sur un Mac de 36 Go. */
export const memLimit = m => (m?.memTotal > 0 ? Math.min(12288, m.memTotal * 0.55) : 6000);
/** Batterie à signaler : débranché ET sous 20 %. Au-dessus (ou niveau inconnu), rien : un voyant jaune « juste parce qu'on n'est pas
 *  branché » fait peur pour rien (Mehdi, 18/12). m.battery = niveau en %. */
export const BATTERY_LOW = 20;
export const lowBattery = m => !!m?.onBattery && m.battery != null && m.battery < BATTERY_LOW;
/** Santé de l'ordinateur (mesures de l'application de bureau). */
export function machineHealth(m) {
  if (!m) return { lvl: 'ok', why: [] };
  const why = []; let lvl = 'ok';
  const up = (l, msg) => { why.push(msg); if (RANK[l] > RANK[lvl]) lvl = l; };
  if (m.thermal === 'critical') up('bad', 'ordinateur très chaud : il se bride'); else if (m.thermal === 'serious') up('warn', 'ordinateur chaud : il commence à se brider');
  if (lowBattery(m)) up('warn', `batterie faible (${m.battery} %) : branche le chargeur`);
  const go = `Régie LED utilise ${(m.mem / 1024).toFixed(1).replace('.', ',')} Go de mémoire${m.memTotal ? ` sur ${Math.round(m.memTotal / 1024)}` : ''}`, max = memLimit(m);
  if (m.mem > max) up('bad', go); else if (m.mem > max * 0.7) up('warn', go);
  return { lvl, why };
}
