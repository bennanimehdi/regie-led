/* Régie LED — « Marge avant saccades » : estime chaque seconde ce qu'il reste de réserve à l'ordinateur, AVANT que le mur ne
 * saccade, avec la cause principale et quoi faire. Calcul pur (aucun accès à la page), testé dans tests/margin.test.js.
 *
 * Chaque point surveillé donne une charge (0 = rien, 1 = limite) ; la plus haute décide de la marge (100 % − charge).
 * - carte graphique et préparation des images : temps mesuré dans la sortie, comparé au temps disponible entre deux images ;
 * - décodage : pixels de vidéo lus par seconde. La capacité réelle de la puce est inconnue : elle s'apprend. Dix secondes fluides
 *   prouvent qu'elle fait au moins autant ; des images perdues pendant dix secondes montrent sa limite. Tant que rien n'est prouvé,
 *   ce point dit au plus « moyenne » (DECODE_MAX) : un M3 Max lit sans peine six 4K à 60 images/s, là où un petit PC cale à deux ;
 * - processeur, chaleur, mémoire (batterie sous 20 % : réserve comptée un peu plus juste, et le chargeur est rappelé) ; avance de lecture des vidéos (disque lent, OneDrive) ;
 * - signes déjà visibles sur 10 s : images en retard, images de vidéo perdues. */

import { lowBattery, memLimit } from './health.js';

export const DECODE_HW = 800e6, DECODE_PER_CORE = 45e6, DECODE_MAX = 0.75, DECODE_APPLE_MAX = 3e9;
/** Capacité de départ du décodage par la carte graphique. Seules les puces dont la capacité a été mesurée ont plus que la valeur
 *  prudente : Apple M… Max / Ultra (deux moteurs vidéo ; banc d'essai : six 4K à 60 i/s sans perte, soit 3 milliards de pixels/s).
 *  Sans cela, quatre vidéos HD occupaient déjà 30 % de la jauge sur un M3 Max qui ne faisait presque rien. */
export const decodeHw = m => (/Apple M\d+ (Max|Ultra)/.test(m?.chip || '') ? DECODE_APPLE_MAX : DECODE_HW);
const WINDOW = 10, WARMUP = 4, SKIP = 5;       // SKIP : secondes ignorées à l'ouverture d'une sortie (toujours hachées)
const avg = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

/** Mémoire des dernières secondes (une par régie). */
export function newMargin() { return { hist: [], load: 0, level: 'ok', since: 0, alertAt: 0, told: false, n: 0, best: 0, limit: 0 }; }

/** Charges d'une seconde. s = { outs: [{ name, fps, ref, late, dropped, gpuMs, workMs, hidden, vids: [{ id, name, w, h, fps, ahead }] }], machine } */
export function loadsOf(s, st = {}) {
  const m = s.machine || {}, outs = s.outs.filter(o => !o.hidden), vids = outs.flatMap(o => o.vids || []);
  const budget = o => 1000 / Math.min(60, Math.max(24, o.ref || 60));
  const px = vids.reduce((a, v) => a + v.w * v.h * (v.fps || 0), 0);
  const cpuDec = m.hwDecode === false, cap = st.limit || Math.max(cpuDec ? Math.max(2, m.cores || 4) * DECODE_PER_CORE : decodeHw(m), (st.best || 0) / 0.6);
  return {
    gpu: outs.reduce((a, o) => a + (o.gpuMs || 0) / budget(o), 0) * 0.9,             // × 0,9 : une carte peu chargée ralentit d'elle-même et paraît plus occupée
    work: Math.max(0, ...outs.map(o => (o.workMs || 0) / budget(o))),
    decode: Math.min(st.limit || cpuDec ? 0.85 : DECODE_MAX, px / cap),
    cpu: Math.max(m.cpu || 0, m.sysCpu || 0) / 95,
    heat: { fair: 0.5, serious: 0.85, critical: 1 }[m.thermal] || 0,
    mem: (m.mem || 0) / memLimit(m),
    disk: vids.some(v => v.ahead != null && v.ahead < 0.5) ? 0.85 : 0,
  };
}

/** Ajoute une seconde de mesures et rend { pct, level: 'ok' | 'warn' | 'bad', label, cause, advice, alert } ; null sans sortie visible. */
export function marginStep(st, s, now = Date.now()) {
  const outs = s.outs.filter(o => !o.hidden);
  if (!outs.length) { st.hist.length = 0; st.level = 'ok'; st.n = 0; return null; }
  const wait = { pct: null, level: 'ok', label: 'mesure en cours…', cause: '', advice: '', note: '', alert: false };
  if (++st.n <= SKIP) return wait;
  const px = outs.flatMap(o => o.vids || []).reduce((a, v) => a + v.w * v.h * (v.fps || 0), 0);
  st.hist.push({ px, loads: loadsOf(s, st), late: Math.max(...outs.map(o => o.late || 0)), dropped: outs.reduce((a, o) => a + (o.dropped || 0), 0), stuck: outs.some(o => o.stuck?.length), slow: outs.some(o => o.ref && o.fps < Math.min(60, o.ref) * 0.85) });
  if (st.hist.length > WINDOW) st.hist.shift();
  if (st.hist.length < WARMUP) return wait;

  const keys = Object.keys(st.hist[0].loads), mean = Object.fromEntries(keys.map(k => [k, avg(st.hist.map(h => h.loads[k])) * (lowBattery(s.machine) && k !== 'mem' && k !== 'decode' ? 1.15 : 1)]));   // batterie faible : la puissance peut baisser d'un coup
  // Une ou deux secondes isolées (lancement d'un clip, changement de scène) ne comptent pas : il en faut au moins trois sur dix.
  const hits = f => st.hist.filter(f).length;
  const late = hits(h => h.late >= 2), drop = hits(h => h.dropped >= 2 || h.stuck), slow = hits(h => h.slow), sign = Math.max(late, drop, slow);
  // Trois secondes propres de suite : c'est fini, la jauge remonte tout de suite (avant, elle restait « épuisée » dix secondes de plus).
  const trouble = h => h.late >= 2 || h.dropped >= 2 || h.stuck || h.slow, calm = !st.hist.slice(-3).some(trouble);
  const seen = calm ? 0 : sign >= 5 ? 1 : sign >= 3 ? 0.85 : 0;
  if (st.hist.length === WINDOW) {                                                   // capacité de décodage apprise (voir plus haut)
    const mid = avg(st.hist.map(h => h.px));
    if (!sign) { st.best = Math.max(st.best, mid); if (mid > st.limit * 0.95) st.limit = 0; }
    else if (drop >= 8 && late < 3 && slow < 3 && mid > 60e6 && !st.hist.some(h => h.loads.disk)) {      // disque lent : rien à apprendre sur la puce
      const l = avg(st.hist.filter(h => h.dropped >= 2).map(h => h.px)); if (l >= st.best) st.limit = l;
    }      // la sortie est fluide, seules les vidéos perdent des images
  }
  const [top, topLoad] = Object.entries(mean).sort((a, b) => b[1] - a[1])[0];
  const load = Math.max(seen, topLoad), pct = Math.round(100 * Math.max(0, 1 - load));
  // Hystérésis de 5 points : la jauge ne clignote pas entre deux états.
  const k = st.level === 'ok' ? 0 : 5;
  const level = pct <= (st.level === 'bad' ? 10 : 5) ? 'bad' : pct <= 20 + k ? 'warn' : 'ok';
  if (level !== st.level) st.told = false;
  st.since = level === st.level ? st.since + 1 : 0; st.level = level;
  const label = level === 'bad' ? 'épuisée' : level === 'warn' ? 'faible' : pct < 45 ? 'moyenne' : 'bonne';
  // Des images de vidéo perdues alors que la sortie reste fluide : c'est la lecture des vidéos. Des saccades sans aucun point chargé :
  // cause inconnue, on le dit, sans accuser un autre logiciel.
  const key = seen > topLoad && drop > Math.max(late, slow) ? 'lost' : seen > topLoad && topLoad < 0.55 ? 'other' : top;
  // Message : le niveau dure depuis 3 s, une fois par épisode, au plus toutes les 2 min. S'il ne tient qu'à des saccades déjà vues, elles doivent
  // durer (cinq secondes sur dix) et continuer en ce moment : pas de message pour une chute de 1 à 4 s, ni une fois que tout va bien.
  const real = seen <= topLoad || (sign >= 5 && st.hist.slice(-3).filter(trouble).length >= 2);
  const alert = level !== 'ok' && st.since >= 3 && !st.told && real && now - st.alertAt > 120000;
  if (alert) { st.alertAt = now; st.told = true; }
  return { pct, level, label, ...explain(level === 'ok' && load < 0.55 ? '' : key, s, outs), main: seen > topLoad || topLoad < 0.1 ? '' : mainOf(top, s, outs), note: lowBattery(s.machine) ? `Batterie faible (${s.machine.battery} %) : branche le chargeur.` : '', alert };
}

/** Point le plus chargé, en quelques mots, même quand tout va bien : sans lui, « 70 % » avec presque rien à l'écran paraissait faux. */
function mainOf(key, s, outs) {
  const m = s.machine || {}, n = outs.flatMap(o => o.vids || []).length, bat = lowBattery(m) ? ', compté plus juste car la batterie est faible' : '';
  switch (key) {
    case 'decode': return `lecture de ${n > 1 ? `${n} vidéos` : 'la vidéo'}${m.hwDecode === false ? ' par le processeur' : ''}`;
    case 'gpu': return 'dessin des images par la carte graphique' + bat;
    case 'work': return 'préparation de chaque image' + bat;
    case 'cpu': { const others = (m.sysCpu || 0) > (m.cpu || 0) + 10;
      return `processeur de l'ordinateur à ${Math.min(100, Math.max(m.cpu || 0, m.sysCpu || 0))} %${others ? ` (la régie : ${m.cpu || 0} %, le reste : autres logiciels)` : ''}${bat}`; }
    case 'heat': return 'chaleur de l\'ordinateur';
    case 'mem': return 'mémoire utilisée par la régie';
    case 'disk': return 'avance de lecture des vidéos (disque)';
    default: return '';
  }
}
const list = a => (a.length > 1 ? a.slice(0, -1).join(', ') + ' et ' + a.at(-1) : a[0] || '');
/** Cause et conseil, en clair. */
function explain(key, s, outs) {
  const m = s.machine || {}, vids = outs.flatMap(o => o.vids || []), big = [...vids].sort((a, b) => b.w * b.h * b.fps - a.w * a.h * a.fps)[0];
  const n = vids.length, nVids = n > 1 ? `${n} vidéos lues en même temps` : 'la vidéo en cours', names = [...new Set(vids.filter(v => v.ahead != null && v.ahead < 0.5).map(v => `« ${v.name} »`))];
  const lighter = big && Math.min(big.w, big.h) > 1200 ? `allège « ${big.name} » (⚡ Alléger, sortie fermée)` : n > 1 ? 'arrête une vidéo, ou mets la même vidéo dans plusieurs zones (elle n\'est lue qu\'une fois)' : 'essaie une version plus légère de la vidéo';
  switch (key) {
    case 'decode': return { cause: `${nVids}${big ? `, la plus lourde : « ${big.name} » (${big.w}×${big.h})` : ''}${m.hwDecode === false ? ', décodées par le processeur' : ''}`,
      advice: lighter + (m.hwDecode === false && m.hwDecodeBest ? ' ; ou menu Affichage → « Décoder les vidéos avec la carte graphique »' : '') };
    case 'gpu': return { cause: 'la carte graphique est très occupée', advice: `retire un effet ou un calque${outs.length > 1 ? ', ou ferme une sortie secondaire' : ''}` };
    case 'work': return { cause: 'la préparation de chaque image prend presque tout le temps disponible', advice: 'retire des calques, ou arrête une vidéo' };
    case 'cpu': { const others = (m.sysCpu || 0) > (m.cpu || 0) * 2 + 10;      // « surtout » : ils prennent plus que la régie (HP, 18/12 : régie 65 %, reste 35 %, et le message accusait le reste)
      return { cause: `processeur à ${Math.min(100, Math.max(m.cpu || 0, m.sysCpu || 0))} %${others ? ', surtout à cause d\'autres logiciels' : ''}`, advice: others ? 'ferme les autres logiciels (navigateur, OneDrive, mises à jour…)' : n ? lighter : 'retire des effets ou des calques' }; }
    case 'heat': return { cause: 'ordinateur chaud : il se bride pour refroidir', advice: 'surélève-le, dégage les aérations, éloigne-le des projecteurs' };
    case 'mem': return { cause: `la régie utilise ${((m.mem || 0) / 1024).toFixed(1).replace('.', ',')} Go de mémoire`, advice: 'dès une pause, ferme et rouvre la régie' };
    case 'disk': return { cause: `${list(names) || 'une vidéo'} n'${names.length > 1 ? 'ont' : 'a'} presque plus d'avance de lecture : disque lent ou OneDrive`, advice: 'garde les vidéos sur le disque de l\'ordinateur, pas sur une clé USB ni OneDrive' };
    case 'lost': return { cause: `${n > 1 ? `${n} vidéos lues en même temps` : n ? 'la vidéo en cours' : 'changement de vidéos'} : des images sont perdues, l'ordinateur n'arrive plus à tout lire${big ? ` (la plus lourde : « ${big.name} », ${big.w}×${big.h})` : ''}`, advice: lighter };
    case 'other': return { cause: 'des saccades, sans surcharge visible dans la régie : cause inconnue', advice: 'appuie sur ⚑ Problème quand ça arrive, pour garder une trace ; par prudence, ferme les autres logiciels' };
    default: return { cause: '', advice: '' };
  }
}
