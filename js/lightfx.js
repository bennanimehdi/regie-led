/* Régie LED — « Effets lumière » : stroboscopes, dimmers, chenillards, couleurs… joués sur les écrans comme sur des projecteurs.
 *
 * Chaque écran (zone) est une « lampe ». Ce module calcule, pour chaque écran et à chaque image, son intensité (0..1), sa
 * couleur et sa phase (0..1, pour les effets qui bougent à l'intérieur de l'écran). Le shader (engine.js, FRAG_LIGHT) ne fait
 * que peindre : il ne décide de rien. Tout ici est une fonction pure du temps (temps du tempo ou secondes) et du clip, donc la
 * régie et la fenêtre de sortie calculent exactement la même chose, et c'est testable sans navigateur (tests/lightfx.test.js).
 *
 * Rendu (lfxMode) :
 *   'image' : sur l'image — la vidéo du dessous s'allume / s'éteint (intensité 0 = noir, 1 = vidéo intacte) ;
 *   'color' : couleur par-dessus l'image (intensité 0 = image intacte, 1 = couleur pleine) ;
 *   'solo'  : couleur sur fond noir (l'image du dessous est cachée).
 */
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** [id, libellé, groupe] — l'ordre est celui du menu. */
export const LFX = [
  ['strobe', 'Strobo', 'Stroboscopes'], ['strobeRandom', 'Strobo aléatoire (orage)', 'Stroboscopes'],
  ['strobeChase', 'Strobo chenillard', 'Stroboscopes'], ['strobeAlt', 'Strobo alterné (un sur deux)', 'Stroboscopes'],
  ['blinder', 'Blinder (flash puis extinction lente)', 'Stroboscopes'],
  ['dimmer', 'Dimmer fixe', 'Dimmers'], ['wave', 'Dimmer en onde', 'Dimmers'], ['phase', 'Dimmer déphasé', 'Dimmers'],
  ['breath', 'Respiration', 'Dimmers'], ['blackout', 'Noir sec', 'Dimmers'],
  ['chase', 'Chenillard', 'Chenillards'], ['pingpong', 'Ping-pong', 'Chenillards'], ['fill', 'Remplissage', 'Chenillards'],
  ['random', 'Aléatoire au tempo', 'Chenillards'], ['twinkle', 'Scintillement', 'Chenillards'],
  ['colorStep', 'Couleurs au tempo', 'Couleurs'], ['rainbow', 'Arc-en-ciel', 'Couleurs'],
  ['sweep', 'Balayage (barre de lumière)', 'Dans chaque écran'], ['wipe', 'Volet (remplit puis vide)', 'Dans chaque écran'],
  ['stripes', 'Rayures qui défilent', 'Dans chaque écran'], ['iris', 'Iris (cercle qui s\'ouvre)', 'Dans chaque écran'],
  ['split', 'Rideau (s\'ouvre du centre)', 'Dans chaque écran'],
];
export const LFX_IDS = LFX.map(x => x[0]);
/** Effets dessinés à l'intérieur de chaque écran : numéro passé au shader (0 = écran uni). */
export const LFX_SPATIAL = { sweep: 1, wipe: 2, stripes: 3, iris: 4, split: 5 };

export const LFX_MODES = [['image', 'Sur l\'image (la vidéo s\'allume / s\'éteint)'], ['color', 'Couleur par-dessus l\'image'], ['solo', 'Couleur sur fond noir']];
export const LFX_BEATS = [[16, '4 mesures'], [8, '2 mesures'], [4, '1 mesure'], [2, '2 temps'], [1, '1 temps'], [0.5, '1/2 temps'], [0.25, '1/4 temps'], [0.125, '1/8 temps'], [0.0625, '1/16 temps']];
export const LFX_SHAPES = [['sine', 'Sinus (doux)'], ['triangle', 'Triangle'], ['sawUp', 'Montée puis coupure'], ['sawDown', 'Coupure puis descente'], ['square', 'Carré (allumé / éteint)']];
export const LFX_ORDERS = [['lr', 'Gauche → droite'], ['rl', 'Droite → gauche'], ['centre', 'Centre → bords'], ['bords', 'Bords → centre'], ['tb', 'Haut → bas'], ['list', 'Ordre de la liste des zones'], ['random', 'Au hasard']];
export const LFX_DIRS = [['h', 'Horizontal (gauche → droite)'], ['h2', 'Horizontal (droite → gauche)'], ['v', 'Vertical (haut → bas)'], ['v2', 'Vertical (bas → haut)']];

/** Réglages communs (valeurs de départ d'un clip « Effets lumière »). frameZones : écrans concernés, vide = tous. */
export const LFX_DEFAULT = {
  lfx: 'strobe', lfxMode: 'color', lfxSync: true, lfxBeats: 0.25, lfxHz: 2, lfxDuty: 0.2, lfxLevel: 1, lfxMin: 0,
  lfxShape: 'sine', lfxSpread: 0, lfxOrder: 'lr', lfxTrail: 0.3, lfxDensity: 0.5, lfxDecay: 0.5, lfxDir: 'h', lfxWidth: 0.2,
  lfxFade: 0.2, lfxNCol: 4, colorA: '#ffffff', colorB: '#ff0040', colorC: '#00b4ff', colorD: '#ffd000', frameZones: [], lfxFrames: true,
};

/** Réglages qui changent quand on choisit un autre effet (pour qu'il marche tout de suite). */
export const LFX_EFFECT_DEFAULTS = {
  strobe: { lfxMode: 'color', lfxBeats: 0.25, lfxDuty: 0.2, lfxSpread: 0 },
  strobeRandom: { lfxMode: 'color', lfxBeats: 0.125, lfxDuty: 0.4, lfxDensity: 0.4 },
  strobeChase: { lfxMode: 'color', lfxBeats: 0.25, lfxDuty: 0.5 },
  strobeAlt: { lfxMode: 'color', lfxBeats: 0.5, lfxDuty: 0.5 },
  blinder: { lfxMode: 'color', lfxBeats: 4, lfxDecay: 0.6, lfxSpread: 0 },
  dimmer: { lfxMode: 'image', lfxLevel: 0.5 },
  wave: { lfxMode: 'image', lfxBeats: 2, lfxShape: 'sine', lfxMin: 0, lfxLevel: 1, lfxSpread: 0 },
  phase: { lfxMode: 'image', lfxBeats: 2, lfxShape: 'sine', lfxMin: 0, lfxLevel: 1, lfxSpread: 360 },
  breath: { lfxMode: 'image', lfxBeats: 8, lfxMin: 0.15, lfxLevel: 1, lfxSpread: 0 },
  blackout: { lfxMode: 'image' },
  chase: { lfxMode: 'image', lfxBeats: 4, lfxTrail: 0.3 },
  pingpong: { lfxMode: 'image', lfxBeats: 4, lfxTrail: 0.3 },
  fill: { lfxMode: 'image', lfxBeats: 8 },
  random: { lfxMode: 'image', lfxBeats: 1, lfxDensity: 0.5, lfxMin: 0, lfxLevel: 1 },
  twinkle: { lfxMode: 'image', lfxSync: false, lfxHz: 3, lfxMin: 0.2, lfxLevel: 1 },
  colorStep: { lfxMode: 'solo', lfxBeats: 1, lfxFade: 0.1, lfxSpread: 0 },
  rainbow: { lfxMode: 'solo', lfxBeats: 8, lfxSpread: 360 },
  sweep: { lfxMode: 'color', lfxBeats: 2, lfxWidth: 0.15, lfxDir: 'h', lfxSpread: 0 },
  wipe: { lfxMode: 'image', lfxBeats: 2, lfxDir: 'h', lfxSpread: 0 },
  stripes: { lfxMode: 'color', lfxBeats: 1, lfxDensity: 0.4, lfxDir: 'h' },
  iris: { lfxMode: 'image', lfxBeats: 2, lfxSpread: 0 },
  split: { lfxMode: 'image', lfxBeats: 2, lfxDir: 'h', lfxSpread: 0 },
};

/** Le « pack » : des effets prêts à jouer, ajoutés d'un coup à la médiathèque. */
export const LFX_PACK = [
  ['Strobo blanc 1/4', 'strobe', {}],
  ['Strobo rapide 1/8', 'strobe', { lfxBeats: 0.125, lfxDuty: 0.3 }],
  ['Strobo sur l\'image', 'strobe', { lfxMode: 'image', lfxDuty: 0.5 }],
  ['Strobo orage', 'strobeRandom', {}],
  ['Strobo chenillard', 'strobeChase', {}],
  ['Strobo alterné', 'strobeAlt', {}],
  ['Blinder', 'blinder', {}],
  ['Noir sec', 'blackout', {}],
  ['Dimmer 50 %', 'dimmer', {}],
  ['Respiration', 'breath', {}],
  ['Dimmer en onde', 'wave', {}],
  ['Dimmer déphasé', 'phase', {}],
  ['Vague gauche → droite', 'phase', { lfxShape: 'triangle', lfxSpread: 180, lfxBeats: 1 }],
  ['Vague centre → bords', 'phase', { lfxOrder: 'centre', lfxSpread: 180 }],
  ['Chenillard', 'chase', {}],
  ['Ping-pong', 'pingpong', {}],
  ['Remplissage', 'fill', {}],
  ['Aléatoire au tempo', 'random', {}],
  ['Scintillement', 'twinkle', {}],
  ['Couleurs au tempo', 'colorStep', {}],
  ['Couleurs décalées', 'colorStep', { lfxSpread: 360 }],
  ['Arc-en-ciel déphasé', 'rainbow', {}],
  ['Flash couleurs', 'strobe', { lfxMode: 'solo', colorA: '#ff0040' }],
  ['Balayage lumineux', 'sweep', {}],
  ['Balayage décalé', 'sweep', { lfxSpread: 360, lfxOrder: 'lr' }],
  ['Volet', 'wipe', {}],
  ['Rayures qui défilent', 'stripes', {}],
  ['Iris', 'iris', {}],
  ['Rideau', 'split', {}],
];

/** Réglages complets d'un effet du pack (ou d'un effet choisi) : défauts communs + défauts de l'effet + retouches. */
export function lfxSettings(lfx, extra = {}) {
  return { ...LFX_DEFAULT, frameZones: [], lfx, ...(LFX_EFFECT_DEFAULTS[lfx] || {}), ...extra };
}

const fract = x => x - Math.floor(x);
/** Hasard déterministe 0..1 : identique dans la régie et dans la sortie. */
export function hash3(a, b, c) { const x = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453; return x - Math.floor(x); }
const seedOf = id => { let h = 7; for (const ch of String(id || '')) h = (h * 31 + ch.charCodeAt(0)) % 9973; return h; };
export const hexRgb = h => { const m = /^#?([0-9a-f]{6})$/i.exec(String(h || '')); const n = m ? parseInt(m[1], 16) : 0xffffff; return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };
function hsv(h) { return [0, 4, 2].map(k => clamp(Math.abs(((h * 6 + k) % 6 + 6) % 6 - 3) - 1, 0, 1)); }
const mixRgb = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

/** Forme d'onde 0..1 à la position f (0..1) du cycle. */
export function waveShape(shape, f) {
  if (shape === 'triangle') return 1 - Math.abs(2 * f - 1);
  if (shape === 'sawUp') return f;
  if (shape === 'sawDown') return 1 - f;
  if (shape === 'square') return f < 0.5 ? 1 : 0;
  return 0.5 - 0.5 * Math.cos(f * Math.PI * 2);
}

/**
 * Rang de chaque écran dans l'ordre choisi. Des écrans à la même place (symétriques pour « centre → bords ») partagent un rang.
 * zones : [{id, src:{x,y,w,h}}] ; renvoie {rank:[…], steps} (steps = nombre de rangs différents, ≥ 1).
 */
export function zoneRanks(zones, order, comp, seed = 0) {
  const n = zones.length; if (!n) return { rank: [], steps: 1 };
  const cx = z => z.src.x + z.src.w / 2, cy = z => z.src.y + z.src.h / 2, mid = (comp?.w || 1) / 2;
  let key;
  if (order === 'rl') key = z => -cx(z);
  else if (order === 'centre') key = z => Math.abs(cx(z) - mid);
  else if (order === 'bords') key = z => -Math.abs(cx(z) - mid);
  else if (order === 'tb') key = z => cy(z);
  else if (order === 'list') key = (z, i) => i;
  else if (order === 'random') key = (z, i) => hash3(seed, i, 3.7);
  else key = z => cx(z);
  const keys = zones.map((z, i) => key(z, i)), tol = order === 'list' || order === 'random' ? 0 : (comp?.w || 1) * 0.01;
  const sorted = [...new Set(keys)].sort((a, b) => a - b), uniq = [];
  for (const k of sorted) if (!uniq.length || k - uniq[uniq.length - 1] > tol) uniq.push(k);
  const rank = keys.map(k => { let r = 0; for (let j = 0; j < uniq.length; j++) if (k >= uniq[j] - tol) r = j; return r; });
  return { rank, steps: uniq.length };
}

/** Position dans le cycle (en cycles) : au tempo (temps ÷ durée du cycle) ou en secondes × vitesse. */
export function lfxPos(c, clock) {
  return c.lfxSync !== false ? (clock.beat || 0) / Math.max(0.01, +c.lfxBeats || 1) : (clock.t || 0) * Math.max(0, +c.lfxHz || 0);
}

/**
 * État de chaque écran : [{I, rgb:[r,g,b], ph}] dans l'ordre de `zones`.
 * I = intensité 0..1, rgb = couleur (sans effet en mode 'image'), ph = phase 0..1 pour les effets dans l'écran.
 */
export function lightState(c, zones, comp, clock) {
  const fx = LFX_IDS.includes(c.lfx) ? c.lfx : 'strobe', seed = seedOf(c.id);
  const { rank, steps } = zoneRanks(zones, c.lfxOrder || 'lr', comp, seed);
  const S = Math.max(1, steps), pos = lfxPos(c, clock), spread = clamp(+c.lfxSpread || 0, 0, 360) / 360;
  const level = clamp(c.lfxLevel ?? 1, 0, 1), min = clamp(+c.lfxMin || 0, 0, 1), duty = clamp(c.lfxDuty ?? 0.2, 0.01, 1);
  const trail = clamp(+c.lfxTrail || 0, 0, 1), dens = clamp(c.lfxDensity ?? 0.5, 0, 1), base = hexRgb(c.colorA);
  const pal = [c.colorA, c.colorB, c.colorC, c.colorD].slice(0, clamp(Math.round(+c.lfxNCol || 4), 2, 4)).map(hexRgb);
  const k0 = Math.floor(pos), f0 = pos - k0;
  return zones.map((z, i) => {
    const r = rank[i] ?? 0, o = r / S, p = pos - spread * o, k = Math.floor(p), f = p - k;
    let I = 1, rgb = base;
    switch (fx) {
      case 'strobe': I = f < duty ? 1 : 0; break;
      case 'strobeRandom': I = f0 < duty && hash3(seed, k0, i) < dens ? 1 : 0; break;
      case 'strobeChase': I = f0 < duty && r === ((k0 % S) + S) % S ? 1 : 0; break;
      case 'strobeAlt': I = f0 < duty && (k0 + r) % 2 === 0 ? 1 : 0; break;
      case 'blinder': I = Math.pow(1 - f, 1 + (1 - clamp(c.lfxDecay ?? 0.5, 0, 1)) * 14); break;
      case 'dimmer': I = 1; break;
      case 'blackout': I = 0; break;
      case 'wave': case 'phase': I = min + (1 - min) * waveShape(c.lfxShape, f); break;
      case 'breath': I = min + (1 - min) * Math.pow(waveShape('sine', f), 1.6); break;
      case 'chase': {                                   // une tête qui passe d'écran en écran, suivie d'une traîne
        const d = (((f0 * S - r) % S) + S) % S;
        I = d < 1 ? 1 : trail > 0 ? clamp(1 - (d - 1) / (trail * Math.max(1, S - 1)), 0, 1) : 0;
        I = Math.max(I, min); break;
      }
      case 'pingpong': {
        const x = (S - 1) * (1 - Math.abs(2 * fract(pos / 2) - 1)), d = Math.abs(x - r);
        I = d <= 0.5 ? 1 : trail > 0 ? clamp(1 - (d - 0.5) / (trail * Math.max(1, S - 1)), 0, 1) : 0;
        I = Math.max(I, min); break;
      }
      case 'fill': I = f0 < 0.5 ? (r < Math.floor(f0 * 2 * (S + 1)) ? 1 : 0) : (r >= Math.floor((f0 - 0.5) * 2 * (S + 1)) ? 1 : 0); I = Math.max(I, min); break;
      case 'random': I = hash3(seed, k0, i) < dens ? 1 : min; break;
      case 'twinkle': { const a = hash3(seed, k0, i), b = hash3(seed, k0 + 1, i), s = f0 * f0 * (3 - 2 * f0); I = min + (1 - min) * (a + (b - a) * s); break; }
      case 'colorStep': {
        const n = pal.length, kk = Math.floor(pos - spread * o * n), ff = fract(pos - spread * o * n), fade = clamp(+c.lfxFade || 0, 0, 1);
        const a = pal[((kk % n) + n) % n], b = pal[(((kk + 1) % n) + n) % n];
        rgb = fade > 0 && ff > 1 - fade ? mixRgb(a, b, (ff - (1 - fade)) / fade) : a; break;
      }
      case 'rainbow': rgb = hsv(fract(p)); break;
      default: I = 1;                                    // effets dans l'écran : la phase f fait le travail dans le shader
    }
    return { I: clamp(I, 0, 1) * (fx === 'blackout' ? 1 : level), rgb, ph: f };
  });
}
