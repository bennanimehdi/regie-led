/* Régie LED — modèle de données partagé par la régie et la fenêtre de sortie.
 *
 * show = {
 *   name, cols, bpm,
 *   comp:   {w,h}  — la « composition » : l'image que l'on crée (px)
 *   output: {w,h}  — la sortie HDMI envoyée au processeur LED (px)
 *   layers: [{id,name,opacity,blend,fade,mute,fx}]      index 0 = calque du fond
 *   clips:  {id: {id,type:'video'|'image'|'slideshow'|'camera'|'screen'|'text'|'gen', name, …}}   ('screen' = fenêtre ou écran capturé en direct)
 *           'slideshow' = diaporama : items:[{src,type,name}], dur (s par image), fade (s), order 'seq'|'random', end 'loop'|'hold'|'next'
 *   cells:  {layerId: [clipId|null, …]}                  la grille (calques × colonnes)
 *   cues:   [{id,name,layers:{layerId: clipId|null},fade,auto}]   le conducteur
 *   slices: [{id,name,on,shape,custom,src:{x,y,w,h,rot} (px composition), dst:[[x,y]×4] (px sortie : HG,HD,BD,BG)}]
 *   customOut : false = la sortie HDMI est la composition telle quelle ; true = chaque zone est posée à son `dst`
 *   master: {opacity}
 * }
 * live = { layers:{layerId:{clipId,t0,fade}}, blackout, mute, test, cue, beat0, dark }   — ce qui joue maintenant (mute : son de sortie coupé)
 * conductors: [{id, name, cues, pos}], condId — plusieurs conducteurs ; show.cues = la liste du conducteur ouvert (même tableau)
 */

export const uid = () => Math.random().toString(36).slice(2, 9);
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export const BLENDS = [['normal', 'Normal'], ['add', 'Addition'], ['screen', 'Écran'], ['multiply', 'Multiplier']];
export const FITS = [['cover', 'Remplir (rogner)'], ['contain', 'Ajuster (entier)'], ['stretch', 'Étirer']];
export const MIRRORS = [[0, 'Aucun'], [1, 'Gauche ↔ droite'], [2, 'Haut ↕ bas'], [3, 'Quatre coins'], [4, 'Kaléidoscope']];
export const STROBES = [[0, 'Arrêté'], [1, '1 par temps'], [2, '2 par temps'], [4, '4 par temps'], [8, '8 par temps']];
export const GENS = [
  ['cadres', 'Cadres des écrans (contours lumineux)'], ['lumiere', 'Effets lumière (strobo, dimmer, chenillard…)'], ['uni', 'Couleur unie'], ['degrade', 'Dégradé animé'], ['barres', 'Bandes verticales'], ['lignes', 'Bandes horizontales'],
  ['plasma', 'Plasma'], ['tunnel', 'Cercles'], ['damier', 'Damier'], ['balayage', 'Balayage'], ['neige', 'Neige'], ['flash', 'Flash au tempo'],
];
/** Réglages par défaut de l'effet « Cadres des écrans » (px de la composition ; frameZones vide = toutes les zones actives). */
export const FRAME_DEFAULT = { frameAnim: 'comete', frameThick: 14, frameGlow: 22, frameRound: 28, frameInset: 4, frameClip: false, frameZones: [], colorA: '#ffd36b', colorB: '#ff6a00', density: 1, speed: 1 };
export const FONTS = ['Helvetica Neue', 'Arial', 'Arial Black', 'Avenir Next', 'Futura', 'Impact', 'Georgia', 'Didot', 'Baskerville',
  'Snell Roundhand', 'Zapfino', 'Brush Script MT', 'Courier New', 'Geeza Pro', 'Al Nile', 'Damascus', 'Baghdad'];

export const FX_DEFAULT = { bri: 1, con: 1, sat: 1, hue: 0, inv: 0, mirror: 0, pix: 0, rgb: 0, tint: '#ffb300', tintAmt: 0, strobe: 0, pulse: 0, zoom: 0, audio: 0 };

export function newLayer(name) {
  return { id: uid(), name, opacity: 1, blend: 'normal', fade: 0.5, mute: false, zone: '', opaque: false, keep: false, fx: { ...FX_DEFAULT } };
}

const CLIP_BASE = { fit: 'cover', scale: 1, x: 0, y: 0, rot: 0, zone: '', cropL: 0, cropR: 0, cropT: 0, cropB: 0 };   // zone : '' = comme le calque, 'all' = toute l'image, sinon id de zone
/** Horloge ou compte à rebours : sur un écran retour, il s'affiche par-dessus le visuel, à la place choisie. */
export const isTimerClip = c => c?.type === 'text' && (c.mode === 'clock' || c.mode === 'countdown');
/** Place du chrono sur un écran retour par défaut : en bas à droite (fractions de l'écran, depuis le haut à gauche). */
export const RETOUR_TIMER = { x: 0.68, y: 0.76, w: 0.3, h: 0.2 };
const normTimer = t => {
  const n = (v, d, lo, hi) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
  const w = n(t?.w, RETOUR_TIMER.w, 0.05, 1), h = n(t?.h, RETOUR_TIMER.h, 0.05, 1);
  return { x: n(t?.x, RETOUR_TIMER.x, 0, 1 - w), y: n(t?.y, RETOUR_TIMER.y, 0, 1 - h), w, h };
};
export function newClip(type, extra = {}) {
  const c = { id: uid(), type, name: '', ...CLIP_BASE };
  if (type === 'video') Object.assign(c, { src: '', end: 'loop', speed: 1, volume: 1, start: 0, stop: 0, hold: true });   // volume : son par la fenêtre de sortie (0 = muet) ; start/stop : portion lue (s, 0 = tout) ; hold : en préparation, figée sur `start` jusqu'à l'envoi
  if (type === 'image') Object.assign(c, { src: '' });
  if (type === 'slideshow') Object.assign(c, { name: 'Diaporama', fit: 'contain', items: [], dur: 5, fade: 1, order: 'seq', end: 'loop', volume: 0 });
  if (type === 'camera') Object.assign(c, { name: 'Caméra', deviceId: '', deviceLabel: '', audio: false, audioDeviceId: '', audioLabel: '', volume: 1 });   // audio : reprendre aussi le son de la source (entrée audio de la carte)
  if (type === 'text') Object.assign(c, {
    name: 'Texte', mode: 'text', text: 'Bienvenue', font: 'Helvetica Neue', size: 14, bold: true, color: '#ffffff',
    align: 'center', valign: 'middle', outline: false, shadow: true, bg: 'none', bgColor: '#000000', bgAlpha: 0.6,
    scroll: false, scrollSpeed: 1, secs: true, cdMode: 'duree', cdMin: 5, cdTime: '20:00', cdEnd: '', hold: true,   // hold : compte à rebours figé en préparation, démarre à l'envoi
  });
  if (type === 'doc') Object.assign(c, { name: 'Document', fit: 'contain', doc: '', pages: 0, page: 0 });   // document à pages ; page = page affichée (à partir de 0)
  if (type === 'screen') Object.assign(c, { name: 'Fenêtre en direct', fit: 'contain', ppt: '', volume: 1 });   // ppt : fichier PowerPoint piloté par la régie ; volume : son de la capture, s'il y en a un
  if (type === 'gen') Object.assign(c, { name: 'Effet', kind: 'plasma', colorA: '#ffb300', colorB: '#1a0033', transp: false, speed: 1, density: 1, sync: false });
  if (type === 'gen' && extra?.kind === 'cadres') Object.assign(c, FRAME_DEFAULT, { frameZones: [] });
  return Object.assign(c, extra);
}

/** Contenu d'un diaporama, nettoyé : une image ou une vidéo de la médiathèque par entrée. */
export function slideshowItems(list) {
  return (Array.isArray(list) ? list : []).filter(i => i && typeof i.src === 'string' && i.src)
    .map(i => ({ src: i.src, type: i.type === 'video' ? 'video' : 'image', name: String(i.name || '') }));
}

/* Formes prédéfinies d'écran : masque appliqué à la zone sur la sortie (et dessiné dans la mire / l'éditeur). */
export const SHAPES = [['rect', 'Rectangle'], ['carre', 'Carré'], ['losange', 'Losange'], ['cercle', 'Cercle / ovale'], ['triangle', 'Triangle ▲'], ['triangle2', 'Triangle ▼'], ['hexagone', 'Hexagone']];
// Index du masque dans les shaders (0 = aucun masque : rectangle et carré ; 6 = forme libre dessinée à la main, masque = texture).
export const SHAPE_INDEX = { rect: 0, carre: 0, losange: 1, cercle: 2, triangle: 3, triangle2: 4, hexagone: 5, libre: 6 };
/** Une forme libre valide : au moins 3 points (u, v) dans le carré unité. */
export const validPoly = poly => Array.isArray(poly) && poly.length >= 3 && poly.every(p => Array.isArray(p) && isFinite(+p[0]) && isFinite(+p[1]));
/** Choix de forme proposés pour une zone : les formes prédéfinies, plus « Forme libre » si la zone en a une. */
export function shapeOptions(z) { return z?.shape === 'libre' && validPoly(z.poly) ? [...SHAPES, ['libre', 'Forme libre (dessinée)']] : SHAPES; }
/** Coins libres dans la composition : z.quad = 4 points (px de la composition : HG, HD, BD, BG). z.src reste la boîte englobante. */
export const validQuad = q => Array.isArray(q) && q.length === 4 && q.every(p => Array.isArray(p) && isFinite(+p[0]) && isFinite(+p[1]));
export const zoneQuad = z => (validQuad(z?.quad) ? z.quad : null);
/** Point (u, v) du carré unité de la zone → composition (px) : à travers les coins libres, sinon le rectangle tourné. */
export function zonePoint(z, u, v) {
  const q = zoneQuad(z);
  if (q) { const r = applyH(squareToQuad(q), u, v); return [r[0], r[1]]; }
  const s = z.src, a = (+s.rot || 0) * Math.PI / 180, dx = (u - 0.5) * s.w, dy = (v - 0.5) * s.h;
  return [s.x + s.w / 2 + Math.cos(a) * dx - Math.sin(a) * dy, s.y + s.h / 2 + Math.sin(a) * dx + Math.cos(a) * dy];
}
/**
 * Partie utile de la composition pour les aperçus de la régie : le rectangle qui entoure les écrans actifs, plus une marge
 * (place pour leurs noms), bornée à la composition. Toute la composition si rien à recadrer (pas d'écran, ou les écrans
 * couvrent déjà presque tout). Ne change jamais ce qui part vers le mur : c'est seulement l'affichage dans la régie.
 */
export function viewRect(show) {
  const comp = show?.comp || { w: 1920, h: 1080 }, full = { x: 0, y: 0, w: comp.w, h: comp.h };
  const pts = (show?.slices || []).filter(z => z?.on && z.src).flatMap(z => [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => zonePoint(z, u, v)));
  if (!pts.length) return full;
  const m = Math.max(16, Math.round(Math.max(comp.w, comp.h) * 0.035));
  const x0 = clamp(Math.floor(Math.min(...pts.map(p => p[0])) - m), 0, comp.w), x1 = clamp(Math.ceil(Math.max(...pts.map(p => p[0])) + m), 0, comp.w);
  const y0 = clamp(Math.floor(Math.min(...pts.map(p => p[1])) - m), 0, comp.h), y1 = clamp(Math.ceil(Math.max(...pts.map(p => p[1])) + m * 1.6), 0, comp.h);
  if (x1 - x0 < 8 || y1 - y0 < 8 || (x1 - x0) * (y1 - y0) > comp.w * comp.h * 0.9) return full;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
/** Tous les contours d'une zone dans le carré unité : la forme prédéfinie, ou le polygone dessiné + les formes collées (`extra`). */
export function shapeGroups(z) { return z?.shape === 'libre' && validPoly(z.poly) ? [shapePoints('libre', z.poly), ...(z.extra || []).filter(validPoly).map(g => shapePoints('libre', g))] : [shapePoints(z?.shape)]; }
/** Contour de la forme dans le carré unité (u vers la droite, v vers le bas). `poly` = points d'une forme libre. */
export function shapePoints(shape, poly) {
  if (shape === 'libre' && validPoly(poly)) return poly.map(p => [clamp(+p[0], 0, 1), clamp(+p[1], 0, 1)]);
  if (shape === 'losange') return [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]];
  if (shape === 'triangle') return [[0.5, 0], [1, 1], [0, 1]];
  if (shape === 'triangle2') return [[0, 0], [1, 0], [0.5, 1]];
  if (shape === 'hexagone') return [[0.5, 0], [1, 0.25], [1, 0.75], [0.5, 1], [0, 0.75], [0, 0.25]];
  if (shape === 'cercle') return Array.from({ length: 48 }, (_, i) => { const a = i / 48 * Math.PI * 2; return [0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a)]; });
  return [[0, 0], [1, 0], [1, 1], [0, 1]];
}

export function fullQuad(w, h) { return [[0, 0], [w, 0], [w, h], [0, h]]; }
export function newSlice(show, name) {
  return { id: uid(), name: name || 'Zone ' + ((show.slices?.length || 0) + 1), on: true, shape: 'rect',
    src: { x: 0, y: 0, w: show.comp.w, h: show.comp.h, rot: 0 }, dst: fullQuad(show.output.w, show.output.h) };
}

/** Show vraiment vide : un seul calque, aucune source, une zone plein cadre. */
export function emptyShow(name = 'Nouveau show') {
  const layers = [newLayer('Calque 1')];
  const show = {
    name, cols: 8, bpm: 120, comp: { w: 1920, h: 1080 }, output: { w: 1920, h: 1080 },
    layers, clips: {}, cells: {}, cues: [], slices: [], master: { opacity: 1 }, customOut: false, keys: [], pool: [], files: [],   // files: [] = médiathèque vide
  };
  for (const l of layers) show.cells[l.id] = Array(show.cols).fill(null);
  show.scenes = [{ id: uid(), name: 'Scène 1', layers: show.layers, cells: show.cells, cols: show.cols }];
  show.sceneId = show.scenes[0].id;
  show.slices.push(newSlice(show, 'Écran principal'));
  return normalizeShow(show);   // ajoute tout ce qu'un show doit avoir (sorties, raccourcis…) : sans ça, l'écran plantait après « Nouveau show »
}
export const QUICK_MAX = 3;                                // places rapides de la barre des scènes
export function defaultShow() {
  const layers = [newLayer('Fond'), newLayer('Média'), newLayer('Titres')];
  const show = {
    name: 'Nouveau show', rev: '', cols: 8, bpm: 120, comp: { w: 1920, h: 1080 }, output: { w: 1920, h: 1080 },
    layers, clips: {}, cells: {}, cues: [], slices: [], master: { opacity: 1 }, customOut: false, keys: [], pool: [], quick: Array(QUICK_MAX).fill(null), files: null,
    outputs: [{ id: 'main', name: 'LED principale', mode: 'comp', zoneId: '', hidden: [], screen: '' }],
  };
  for (const l of layers) show.cells[l.id] = Array(show.cols).fill(null);
  show.scenes = [{ id: uid(), name: 'Scène 1', layers: show.layers, cells: show.cells, cols: show.cols }];
  show.sceneId = show.scenes[0].id;
  show.slices.push(newSlice(show, 'Écran principal'));
  show.conductors = [{ id: uid(), name: 'Conducteur 1', cues: show.cues, pos: -1 }]; show.condId = show.conductors[0].id;
  // Quelques clips prêts à l'emploi pour ne pas démarrer devant une grille vide.
  const put = (li, col, clip) => { show.clips[clip.id] = clip; show.cells[layers[li].id][col] = clip.id; };
  put(0, 0, newClip('gen', { name: 'Plasma or', kind: 'plasma', colorA: '#ffb300', colorB: '#2a0d00' }));
  put(0, 1, newClip('gen', { name: 'Dégradé bleu', kind: 'degrade', colorA: '#0a5cff', colorB: '#060024' }));
  put(0, 2, newClip('gen', { name: 'Bandes', kind: 'barres', colorA: '#ffffff', colorB: '#000000', sync: true }));
  put(2, 0, newClip('text', { name: 'Bienvenue', text: 'Bienvenue' }));
  put(2, 1, newClip('text', { name: 'Horloge', mode: 'clock', size: 22 }));
  put(2, 2, newClip('text', { name: 'Compte à rebours', mode: 'countdown', size: 26, cdMin: 5 }));
  return show;
}

/** Complète un show chargé (fichier ancien ou incomplet) pour que le reste du code n'ait rien à vérifier. */
/** Transitions de « Envoyer à la sortie » (id = valeur de show.take.mode et de live.layers[x].tr). */
export const TRANSITIONS = [
  { id: 'fade', name: 'Fondu', hint: 'Fondu enchaîné : l\'ancienne image s\'efface pendant que la nouvelle apparaît' },
  { id: 'cut', name: 'Coupure', hint: 'Changement instantané, sans transition' },
  { id: 'dip', name: 'Par le noir', hint: 'L\'ancienne image descend au noir, puis la nouvelle monte' },
  { id: 'wipe', name: 'Volet →', hint: 'La nouvelle image recouvre l\'ancienne de gauche à droite' },
  { id: 'wipedown', name: 'Volet ↓', hint: 'La nouvelle image recouvre l\'ancienne de haut en bas' },
  { id: 'slide', name: 'Glisser ←', hint: 'La nouvelle image pousse l\'ancienne vers la gauche' },
  { id: 'iris', name: 'Iris', hint: 'La nouvelle image s\'ouvre en cercle depuis le centre' },
  { id: 'zoom', name: 'Zoom', hint: 'La nouvelle image arrive en zoomant pendant que l\'ancienne s\'efface en grossissant' },
];
const TR_CODE = { fade: 0, cut: 0, dip: 0, wipe: 1, wipedown: 2, slide: 3, iris: 4, zoom: 5 };
/** Code de la transition pour le moteur (0 = simple fondu d'opacité). */
export const transitionCode = id => TR_CODE[id] || 0;

/** Identifiants d'un fichier de show fabriqué ou abîmé : ils sont écrits tels quels dans la page, donc lettres, chiffres, « - _ : . » seulement. */
function safeIds(s) {
  const bad = new Set(), ok = id => /^[\w:.-]*$/.test(id);
  const see = v => { if (Array.isArray(v)) v.forEach(see); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k === 'id' && typeof x === 'string' && !ok(x)) bad.add(x); see(x); } };
  see(s); for (const k of Object.keys(s.clips || {})) if (!ok(k)) bad.add(k);
  if (!bad.size) return s;
  let j = JSON.stringify(s); for (const id of bad) j = j.split(JSON.stringify(id)).join(JSON.stringify(uid()));
  return JSON.parse(j);
}
export function normalizeShow(s) {
  const d = defaultShow();
  if (s && typeof s === 'object') s = safeIds(s);
  const first = s && typeof s === 'object' && !(Array.isArray(s.layers) && s.layers.length) && Array.isArray(s.scenes) ? s.scenes.find(x => Array.isArray(x?.layers) && x.layers.length) : null;      // calques absents mais scènes présentes : le show n'est pas vide
  if (first) s = { ...s, layers: first.layers, cells: first.cells, cols: first.cols, sceneId: first.id };
  if (!s || typeof s !== 'object' || !Array.isArray(s.layers) || !s.layers.length) return s === d ? d : normalizeShow({ ...d });      // show neuf : tous ses champs, comme un show relu
  const show = { ...s };
  show.name = String(show.name || 'Show');
  show.rev = typeof show.rev === 'string' ? show.rev.slice(0, 40) : '';      // change à chaque enregistrement : dit si la copie locale de la régie est plus récente que le disque
  show.cols = clamp(Math.round(+show.cols || 8), 1, 32);
  show.bpm = clamp(+show.bpm || 120, 20, 300);
  const dim = (o, dw, dh) => ({ w: clamp(Math.round(+o?.w || dw), 16, 16384), h: clamp(Math.round(+o?.h || dh), 16, 16384) });
  show.comp = dim(show.comp, 1920, 1080);
  show.output = dim(show.output, 1920, 1080);
  show.master = { opacity: clamp(+(show.master?.opacity ?? 1), 0, 1) };
  show.customOut = show.customOut === true;
  // Transition de « Envoyer à la sortie » : fondu (durée en s) ou coupure franche.
  show.take = { mode: TRANSITIONS.some(t => t.id === show.take?.mode) ? show.take.mode : 'fade', dur: clamp(+show.take?.dur >= 0 ? +show.take.dur : 0.5, 0, 10) };      // false : la sortie reproduit la composition telle quelle
  show.audioOut = typeof show.audioOut === 'string' ? show.audioOut : '';          // périphérique de sortie du son ('' = celui du Mac)
  show.audioOutLabel = typeof show.audioOutLabel === 'string' ? show.audioOutLabel : '';
  show.clips = show.clips && typeof show.clips === 'object' ? show.clips : {};
  for (const [id, c] of Object.entries(show.clips)) {
    if (!c || !c.type) { delete show.clips[id]; continue; }
    show.clips[id] = { ...newClip(c.type), ...c, id };
    if (c.pages != null) show.clips[id].pages = Math.max(1, Math.round(+c.pages) || 1);      // écrit tel quel dans la page de la régie : un nombre, rien d'autre
    if (c.type === 'slideshow') show.clips[id].items = slideshowItems(c.items);
  }
  // Scènes : chaque scène a sa propre grille (calques + cases + nb de colonnes). show.layers / cells / cols = la scène en cours
  // d'édition (mêmes tableaux que dans show.scenes, voir bindScene). Un show ancien sans scènes en reçoit une faite de sa grille.
  const normScene = (sc, i) => {
    sc ||= {};
    const cols = clamp(Math.round(+sc.cols || show.cols || 8), 1, 32);
    const layers = (Array.isArray(sc.layers) && sc.layers.some(l => l && typeof l === 'object') ? sc.layers.filter(l => l && typeof l === 'object') : [newLayer('Fond')]).map(l => ({ ...newLayer(l.name || 'Calque'), ...l, id: l.id || uid(), fx: { ...FX_DEFAULT, ...(l.fx || {}) } }));
    const cells = {};
    for (const l of layers) {
      const row = Array.isArray(sc.cells?.[l.id]) ? sc.cells[l.id].slice(0, cols) : [];
      while (row.length < cols) row.push(null);
      cells[l.id] = row.map(id => (id && show.clips[id] ? id : null));
    }
    return { id: sc.id || uid(), name: String(sc.name || 'Scène ' + (i + 1)), layers, cells, cols };
  };
  const scenes = Array.isArray(show.scenes) && show.scenes.length ? show.scenes : [{ id: show.sceneId, name: 'Scène 1', layers: show.layers, cells: show.cells, cols: show.cols }];
  show.scenes = scenes.map(normScene);
  if (!show.scenes.some(sc => sc.id === show.sceneId)) show.sceneId = show.scenes[0].id;
  bindScene(show, show.sceneId);
  // Conducteurs : chacun sa liste de séquences et sa position. Un show ancien (une seule liste show.cues) en reçoit un.
  const normCues = list => (Array.isArray(list) ? list : []).filter(c => c && typeof c === 'object').map(c => ({ id: c.id || uid(), name: c.name || 'Séquence', layers: { ...(c.layers || {}) }, fade: +c.fade >= 0 ? +c.fade : 1, auto: +c.auto > 0 ? Math.min(AUTO_MAX, +c.auto) : 0, sceneId: typeof c.sceneId === 'string' ? c.sceneId : '' }));
  const conds = Array.isArray(show.conductors) && show.conductors.length ? show.conductors : [{ id: show.condId, name: 'Conducteur 1', cues: show.cues, pos: -1 }];
  show.conductors = conds.filter(c => c && typeof c === 'object').map((c, i) => ({ id: c.id || uid(), name: String(c.name || 'Conducteur ' + (i + 1)).slice(0, 40), cues: normCues(c.cues), pos: Number.isInteger(c.pos) ? c.pos : -1 }));
  if (!show.conductors.length) show.conductors = [{ id: uid(), name: 'Conducteur 1', cues: [], pos: -1 }];
  bindConductor(show, show.condId);
  show.pool = (Array.isArray(show.pool) ? show.pool : []).filter((id, i, a) => show.clips[id] && a.indexOf(id) === i);   // éléments créés (texte, effet, diaporama…) rangés dans la médiathèque
  // Places rapides (barre des scènes) : 3 clips communs à toutes les scènes, null = place vide.
  show.quick = Array.from({ length: QUICK_MAX }, (_, i) => { const id = Array.isArray(show.quick) ? show.quick[i] : null; return typeof id === 'string' && show.clips[id] ? id : null; });
  // Médiathèque du show : noms des fichiers (media/), « doc:<id> », « ppt:<nom> ». null = show ancien : tout le dossier est visible.
  show.files = Array.isArray(show.files) ? show.files.filter((f, i, a) => typeof f === 'string' && f && a.indexOf(f) === i) : null;
  // Ordre de la médiathèque choisi à la main (shows anciens sans « files » ; sinon c'est l'ordre de « files » qui compte).
  show.libOrder = Array.isArray(show.libOrder) ? show.libOrder.filter((f, i, a) => typeof f === 'string' && f && a.indexOf(f) === i) : [];
  show.keys = (Array.isArray(show.keys) ? show.keys : []).filter(k => k && k.code && k.action && !(k.scene && !show.scenes.some(s => s.id === k.scene))).map(k => ({ code: String(k.code), shift: !!k.shift, alt: !!k.alt, meta: !!k.meta, action: String(k.action), target: k.target == null ? '' : String(k.target), scene: show.scenes.some(s => s.id === k.scene) ? k.scene : '' }));   // scene : '' = valable dans toutes les scènes
  // Sorties : la principale (id 'main' = la LED, avec le mapping) + d'autres écrans (retour conférenciers, autre salle…).
  // Chaque sortie montre toute la composition ou une seule zone en plein cadre, sans les calques listés dans `hidden`.
  const allLayerIds = new Set(show.scenes.flatMap(sc => sc.layers.map(l => l.id)));
  // mode : 'comp' (toute la composition), 'zone' (une zone en plein cadre) ou 'retour' (écran retour conférenciers : fichiers marqués
  // « retour » en entier + chrono placé à la main + affiche de repos). La sortie principale reste toujours en 'comp'.
  const normOut = (o, i) => ({ id: i === 0 ? 'main' : (o.id || uid()), name: String(o.name || (i === 0 ? 'LED principale' : 'Sortie ' + (i + 1))).slice(0, 40), mode: i > 0 && (o.mode === 'zone' || o.mode === 'retour') ? o.mode : 'comp', zoneId: typeof o.zoneId === 'string' ? o.zoneId : '', hidden: (Array.isArray(o.hidden) ? o.hidden : []).filter(id => allLayerIds.has(id)), screen: typeof o.screen === 'string' ? o.screen : '',
    timer: normTimer(o.timer), idleFit: ['contain', 'cover', 'stretch'].includes(o.idleFit) ? o.idleFit : 'stretch', idle: o.idle && typeof o.idle.src === 'string' && o.idle.src ? { src: o.idle.src, type: o.idle.type === 'video' ? 'video' : 'image', name: String(o.idle.name || '').slice(0, 120) } : null });
  const outs = Array.isArray(show.outputs) ? show.outputs.filter(o => o && typeof o === 'object') : [];
  if (!outs.length || outs[0].id !== 'main') outs.unshift({ id: 'main', name: 'LED principale', ...(outs.find(o => o.id === 'main') || {}) });
  show.outputs = outs.filter((o, i, a) => i === 0 || (o.id !== 'main' && a.findIndex(x => x.id === o.id) === i)).map(normOut);
  show.slices = (Array.isArray(show.slices) ? show.slices : []).filter(z => z && z.src && Array.isArray(z.dst) && z.dst.length === 4 && z.dst.every(p => Array.isArray(p)))
    .map(z => ({ id: z.id || uid(), name: z.name || 'Zone', on: z.on !== false, custom: z.custom === true, ...(validQuad(z.quad) ? { quad: z.quad.map(p => [Math.round(+p[0]), Math.round(+p[1])]) } : {}), shape: z.shape in SHAPE_INDEX && (z.shape !== 'libre' || validPoly(z.poly)) ? z.shape : 'rect', ...(z.shape === 'libre' && validPoly(z.poly) ? { poly: z.poly.map(p => [clamp(+p[0], 0, 1), clamp(+p[1], 0, 1)]), ...(Array.isArray(z.extra) && z.extra.some(validPoly) ? { extra: z.extra.filter(validPoly).map(g => g.map(p => [clamp(+p[0], 0, 1), clamp(+p[1], 0, 1)])) } : {}) } : {}), src: { x: +z.src.x || 0, y: +z.src.y || 0, w: Math.max(1, +z.src.w || 1), h: Math.max(1, +z.src.h || 1), rot: +z.src.rot || 0 }, dst: z.dst.map(p => [+p[0] || 0, +p[1] || 0]), ...(+z.pitch > 0 ? { pitch: +z.pitch, pw: +z.pw || 0, ph: +z.ph || 0 } : {}) }));   // pitch/pw/ph : écran LED (mm, m, m) saisi dans Mapping
  if (!show.slices.length) show.slices.push(newSlice(show, 'Écran principal'));
  show.stage3d = normalizeStage3d(show.stage3d, show.slices);
  show.pitch = +show.pitch > 0 ? Math.min(40, +show.pitch) : 0;      // pitch du mur (mm) pour lire la composition en mètres ; 0 = pas encore choisi (3,9 affiché)
  return show;
}

/** Compte à rebours vers une heure : l'occurrence la plus utile. Dépassée depuis moins de 6 h : « terminé » ; sinon la prochaine. Avant, l'heure
 *  était toujours celle du jour : « 00:30 » lancé à 23 h affichait la fin tout de suite, et un chrono fini repartait pour 24 h à minuit. */
export function nextHour(now, hhmm) {
  const [h, m] = String(hhmm || '0:0').split(':').map(Number), d = new Date(now); d.setHours(h || 0, m || 0, 0, 0);
  if (d.getTime() < now - 6 * 3600e3) d.setDate(d.getDate() + 1); else if (d.getTime() > now + 18 * 3600e3) d.setDate(d.getDate() - 1);
  return d.getTime();
}
/** Vitesse d'un clip changée pendant qu'il joue : son heure de lancement est recalculée pour que « temps écoulé × vitesse » ne bouge pas. Sinon une autre
 *  sortie ouverte ensuite, ou une reconstruction, montrait un autre moment. `doux` : la lecture en cours n'est pas recalée, elle y est déjà. */
export function keepPlace(L, old, speed, now) {
  if (!(old > 0) || !(speed > 0) || old === speed) return;
  const ref = L.pausedAt || now; L.at ||= L.t0; L.t0 = Math.round(ref - (ref - L.t0) * old / speed); L.doux = L.t0;
}

export const mainOutput = () => ({ id: 'main', name: 'LED principale', mode: 'comp', zoneId: '', hidden: [], screen: '' });
export function outputById(show, id) { return (show.outputs || []).find(o => o.id === (id || 'main')) || show.outputs?.[0] || mainOutput(); }
export function newOutput(show, name) { return { id: uid(), name: name || 'Sortie ' + ((show.outputs?.length || 1) + 1), mode: 'comp', zoneId: '', hidden: [], screen: '' }; }
/** Sortie éteinte ? « Noir » les éteint toutes ; live.dark = exceptions { idSortie: true éteinte | false allumée }. */
export function isDark(live, id = 'main') { return live?.dark?.[id] ?? !!live?.blackout; }
/** Éteint ou rallume une seule sortie. Toutes dans le même état = simple « Noir » (ou plus de noir du tout), sans exception. */
export function setDark(show, live, id, on) {
  const ids = (show.outputs?.length ? show.outputs : [mainOutput()]).map(o => o.id), now = Object.fromEntries(ids.map(i => [i, i === id ? !!on : isDark(live, i)]));
  if (ids.every(i => now[i] === now[ids[0]])) { live.blackout = now[ids[0]]; live.dark = {}; return; }
  live.dark = Object.fromEntries(ids.filter(i => now[i] !== !!live.blackout).map(i => [i, now[i]]));
}
/** Suite automatique d'une séquence, en secondes (10 h au plus : au-delà de 24 jours, une minuterie de navigateur part tout de suite). */
export const AUTO_MAX = 36000;
/** Ce qui est à la sortie, relu dans la copie locale après un rechargement de la régie : le mur doit être retrouvé tel quel, noir compris. */
export function restoreLive(show, saved) {
  const l = emptyLive(); if (!saved?.layers) { l.sceneId = ''; return l; }
  l.sceneId = sceneById(show, saved.sceneId) ? saved.sceneId : show.sceneId;
  for (const layer of layersFor(show, l)) {
    const L = saved.layers[layer.id];
    if (L?.clipId && show.clips[L.clipId]) l.layers[layer.id] = { clipId: L.clipId, t0: +L.t0 || Date.now(), fade: L.fade, ...(L.tr ? { tr: L.tr } : {}), ...(L.pausedAt ? { pausedAt: +L.pausedAt } : {}), ...(L.at ? { at: +L.at } : {}) };
  }
  l.cue = Number.isInteger(saved.cue) && saved.cue < show.cues.length ? saved.cue : -1;
  if (l.cue >= 0 && +saved.autoAt > 0) l.autoAt = +saved.autoAt;
  l.mute = !!saved.mute; l.blackout = !!saved.blackout; l.beat0 = +saved.beat0 || l.beat0;
  for (const o of show.outputs || []) if (typeof saved.dark?.[o.id] === 'boolean') l.dark[o.id] = saved.dark[o.id];
  return l;
}
/** Zones fusionnées, séparées (`to` = la nouvelle) ou supprimées (`to` = '') : tout ce qui les visait suit, dans toutes les scènes, les clips et
 *  les sorties. Oubliée dans une autre scène, une zone disparue faisait passer ses clips sur toute l'image. */
export function replaceZones(show, from, to = '') {
  const old = new Set(from);
  for (const sc of show.scenes) for (const l of sc.layers) if (old.has(l.zone)) l.zone = to;
  for (const c of Object.values(show.clips)) {
    if (old.has(c.zone)) c.zone = to || (show.quick.includes(c.id) ? 'all' : '');
    if (Array.isArray(c.frameZones) && c.frameZones.some(id => old.has(id))) {
      c.frameZones = [...new Set(c.frameZones.map(id => (old.has(id) ? to : id)).filter(Boolean))];
      if (!c.frameZones.length) c.frameZones = ['-'];                                 // liste vide = « tous les écrans » : ce n'est pas ce qui était choisi
    }
  }
  for (const o of show.outputs) if (old.has(o.zoneId)) { o.zoneId = to; if (!to && o.mode === 'zone') o.mode = 'comp'; }
}
export function emptyLive() { return { layers: {}, blackout: false, dark: {}, mute: false, test: false, cue: -1, beat0: Date.now(), sceneId: '' }; }

/** Fait de la scène `id` la scène en cours d'édition : show.layers / cells / cols pointent sur ses tableaux. */
export function bindScene(show, id) {
  const sc = show.scenes.find(s => s.id === id) || show.scenes[0];
  show.sceneId = sc.id; show.layers = sc.layers; show.cells = sc.cells; show.cols = sc.cols;
  return sc;
}
/** Ouvre le conducteur `id` : show.cues pointe sur sa liste (même tableau). */
export function bindConductor(show, id) {
  const c = show.conductors.find(x => x.id === id) || show.conductors[0];
  show.condId = c.id; show.cues = c.cues;
  return c;
}
export function newConductor(show, name) { return { id: uid(), name: name || 'Conducteur ' + ((show.conductors?.length || 0) + 1), cues: [], pos: -1 }; }
/** Toutes les séquences de tous les conducteurs. */
export const allCues = show => (show.conductors || [{ cues: show.cues || [] }]).flatMap(c => c.cues);
export function sceneById(show, id) { return (show.scenes || []).find(s => s.id === id) || null; }
/** Calques à afficher pour un état de lecture (la scène qu'il désigne, sinon la scène en cours d'édition). */
export function layersFor(show, state) { return sceneById(show, state?.sceneId)?.layers || show.layers; }
export function newScene(show, name) {
  const layers = [newLayer('Fond'), newLayer('Média'), newLayer('Titres')], cells = {}, cols = 8;
  for (const l of layers) cells[l.id] = Array(cols).fill(null);
  return { id: uid(), name: name || 'Scène ' + ((show.scenes?.length || 0) + 1), layers, cells, cols };
}

/** Supprime les clips qui ne sont plus utilisés ni dans une grille ni dans le conducteur. */
/** `keep` : clips encore à l'écran, à garder même s'ils ne sont plus rangés nulle part. */
export function pruneClips(show, keep = []) {
  const used = new Set(keep);
  for (const sc of show.scenes || [{ cells: show.cells }]) for (const row of Object.values(sc.cells)) for (const id of row) if (id) used.add(id);
  for (const c of allCues(show)) for (const id of Object.values(c.layers)) if (id) used.add(id);
  for (const id of show.quick || []) if (id) used.add(id);                          // places rapides
  for (const id of show.pool || []) used.add(id);                                   // éléments créés, gardés dans la médiathèque
  for (const id of Object.keys(show.clips)) if (!used.has(id)) delete show.clips[id];
}

/** Place rapide : calque qui affiche ce clip dans la scène ouverte, et calques à éteindre pour qu'il se voie.
 *  Clip sur toute l'image : il prend la place de tout, sauf des calques « Reste affiché ». Clip d'une zone : il ne remplace que ce
 *  qui joue dans cette zone, les autres écrans continuent. `layers` = état de lecture (préparation ou sortie). null : aucun calque libre. */
export function quickPlan(show, clip, layers, list = show.layers) {
  const zoneOf = (c, l) => { const id = c?.zone === 'all' ? '' : (c?.zone || l.zone || ''); return show.slices.some(z => z.id === id) ? id : ''; };
  const zone = zoneOf(clip, { zone: '' }), playing = l => show.clips[layers[l.id]?.clipId] || null;
  const usable = list.filter(l => !l.mute && +l.opacity > 0 && !(show.outputs?.[0]?.hidden || []).includes(l.id) && !(l.keep && playing(l) && playing(l) !== clip));
  // Le calque le plus neutre : pas « Reste affiché », opaque, mélange normal ; à égalité, celui du fond (toute l'image) ou du haut (zone).
  const score = l => (l.keep ? 4 : 0) + (+l.opacity < 1 ? 2 : 0) + (l.blend && l.blend !== 'normal' ? 2 : 0);
  const best = list => list.reduce((a, l) => (a && score(a) <= score(l) ? a : l), null);
  // Une image ou une vidéo pleine sur un calque plus haut cacherait l'affiche d'une zone : on prend alors un calque libre au-dessus d'elle.
  const hides = l => { const c = playing(l); return c && c !== clip && !l.keep && !zoneOf(c, l) && +l.opacity === 1 && (!l.blend || l.blend === 'normal') && ['video', 'image', 'slideshow', 'doc', 'camera', 'screen'].includes(c.type); };
  const top = zone ? list.findLastIndex(hides) : -1, above = l => list.indexOf(l) > top;
  const layer = zone
    ? best(usable.filter(l => l.zone === zone && above(l))) || best(usable.filter(l => !l.zone && above(l) && (!playing(l) || playing(l) === clip)).reverse()) || best(usable.filter(l => l.zone === zone)) || best(usable.filter(l => !l.zone && (!playing(l) || playing(l) === clip)).reverse())
    : best(usable.filter(l => !l.zone)) || best(usable);
  if (!layer) return null;
  return { layer: layer.id, stop: list.filter(l => l !== layer && !l.keep && playing(l) && (!zone || zoneOf(playing(l), l) === zone)).map(l => l.id) };
}

/* ---------- Géométrie du mapping ---------- */

/** Homographie carré unité → quadrilatère (points HG,HD,BD,BG). Renvoie 9 nombres, ligne par ligne. */
export function squareToQuad(q) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const dx1 = x1 - x2, dx2 = x3 - x2, sx = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2, dy2 = y3 - y2, sy = y0 - y1 + y2 - y3;
  const det = dx1 * dy2 - dx2 * dy1;
  let g = 0, h = 0;
  if (Math.abs(det) > 1e-12 && (Math.abs(sx) > 1e-12 || Math.abs(sy) > 1e-12)) {
    g = (sx * dy2 - dx2 * sy) / det;
    h = (dx1 * sy - sx * dy1) / det;
  }
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}

export function invert3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-14) return null;
  const s = 1 / det;
  return [A * s, (c * h - b * i) * s, (b * f - c * e) * s, B * s, (a * i - c * g) * s, (c * d - a * f) * s, C * s, (b * g - a * h) * s, (a * e - b * d) * s];
}

export function applyH(m, x, y) {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w, w];
}

/** Matrice sortie(0..1) → coordonnées de la zone (0..1), ou null si le quadrilatère est dégénéré. */
export function sliceMatrix(slice, outW, outH) {
  const q = slice.dst.map(p => [p[0] / outW, p[1] / outH]);
  const inv = invert3(squareToQuad(q));
  if (!inv) return null;
  const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
  const w = inv[6] * cx + inv[7] * cy + inv[8];
  return w < 0 ? inv.map(v => -v) : inv;       // w positif à l'intérieur de la zone
}

export function quadBounds(q) {
  const xs = q.map(p => p[0]), ys = q.map(p => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const n = m ? parseInt(m[1], 16) : 0xffffff;
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
}

/** Scène 3D (js/stage3d.js) : position en mètres de chaque zone ; on garde celles des zones qui existent encore. */
const n0 = v => (Number.isFinite(+v) ? +v : 0);
export function normalizeStage3d(st, slices) {
  const ids = new Set((slices || []).map(z => z.id)), screens = {};
  for (const [id, e] of Object.entries(st?.screens || {})) {
    if (!ids.has(id) || !e || typeof e !== 'object') continue;
    const o = { x: n0(e.x), y: Math.max(0, n0(e.y)), z: n0(e.z), rot: n0(e.rot), tilt: Math.max(-80, Math.min(80, n0(e.tilt))) };
    if (+e.w > 0 && +e.h > 0) { o.w = +e.w; o.h = +e.h; }
    screens[id] = o;
  }
  return { screens };
}

/* ---------- vidéos allégées : taille des copies (serveur : optimise.js ; régie : choix copie ou original) ---------- */
/** Plus petit côté jamais descendu en dessous de 1080 : le 1080p reste la référence, même pour un petit mur. */
export const OPT_MIN_SIDE = 1080;
/** Taille d'une copie allégée pour une composition comp = {w, h} : de quoi couvrir toute la composition pixel pour pixel, au
 *  moins du 1080p (plus petit côté), jamais plus grande que l'original. null = pas la peine (déjà légère, en H.264). */
export function optTargetSize(info, comp) {
  if (!info?.w || !info?.h) return null;
  const cw = Math.max(1, +comp?.w || 1920), ch = Math.max(1, +comp?.h || 1080);
  const k = Math.min(1, Math.max(cw / info.w, ch / info.h, OPT_MIN_SIDE / Math.min(info.w, info.h)));
  const even = x => Math.max(2, Math.round(x / 2) * 2);
  const w = even(info.w * k), h = even(info.h * k);
  const smaller = w * h <= info.w * info.h * 0.6;              // au moins 40 % de pixels en moins, sinon ce n'est pas la peine
  if (!smaller && info.codec === 'h264') return null;
  return { w, h };
}
/** La copie suffit-elle pour cette composition ? (mur agrandi depuis : on revient à l'original, plus net.) */
export function optCopyFits(entry, comp) {
  if (!entry?.w || !entry?.ow) return false;
  const need = optTargetSize({ w: entry.ow, h: entry.oh, codec: 'autre' }, comp);
  return !need || (entry.w >= need.w - 2 && entry.h >= need.h - 2);
}
