/* Régie LED — réglages graphiques de Chromium sous Windows. Calcul pur, testé dans tests/graphique.test.js.
 * Vidéos décodées par la carte graphique, 25/12, HP (Iris Xe) et Lenovo (RTX 4050) : sans attendre l'écran. Le fil qui décode est aussi celui qui
 * attendait l'écran à chaque image ; il ne lui restait plus de temps pour décoder (5 à 28 % des images à 60 par seconde, contre 99 à 100 % sans
 * cette attente). Décodeur Direct3D 12 essayé et écarté du réglage normal : il survit mieux à une coupure de la carte, mais ne rend pas la mémoire des
 * vidéos fermées (HP, une colonne toutes les 800 ms pendant 1 min : 4,9 Go contre 1,6). Il reste au menu, pour comparer. */
export const GFX_MODES = {
  normal: { label: 'Normal (recommandé)', sw: [] },
  d3d12: { label: 'Essai : décodeur Direct3D 12', sw: [['enable-features', 'D3D12VideoDecoder'], ['disable-gpu-vsync']] },
  classique: { label: 'Compatibilité : ancien décodeur (comme la bêta 26)', sw: [] },
  nodcomp: { label: 'Compatibilité A : sans composition directe', sw: [['disable-direct-composition']] },
  opengl: { label: 'Compatibilité B : moteur OpenGL', sw: [['use-angle', 'gl']] },
};
/** « novsync » (bêta 26, compatibilité C) est devenu le réglage normal. */
export const gfxModeOf = id => (Object.hasOwn(GFX_MODES, id) ? id : 'normal');

/** Réglages à poser avant l'ouverture. hw = vidéos décodées par la carte graphique. fluide = nouveau réglage actif : la sortie dessine toujours au
 *  rythme de l'écran (cadence.js ne la ralentit pas). */
export function graphics({ platform, mode, hw }) {
  const id = gfxModeOf(mode), sw = [...GFX_MODES[id].sw], fluide = platform === 'win32' && !!hw && (id === 'normal' || id === 'd3d12');
  if (id === 'normal' && (fluide || mode === 'novsync')) sw.push(['disable-gpu-vsync']);      // ancien choix « C » gardé aussi quand le processeur décode
  return { switches: sw, fluide };
}
