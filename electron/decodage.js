/* Régie LED — Windows : qui décode les vidéos, la carte graphique ou le processeur ? Calcul pur, testé dans tests/decodage.test.js. */
export const GPU_INTEL = 0x8086, GPU_NVIDIA = 0x10de, GPU_AMD = 0x1002;

/** Choix automatique : carte graphique avec une puce Intel, et avec une NVIDIA si le réglage fluide est actif (graphique.js). Lenovo RTX 4050, 25/12 :
 *  sans attendre l'écran, la carte lit 16 vidéos Full HD ou 4 vidéos 4K à 60 (processeur : 8 et 2) et le H.265 ; avec l'ancien réglage, elle figeait
 *  tout. AMD : jamais essayé, le processeur. Si la carte s'arrête plusieurs fois, retour au processeur (incidents.js). */
export const autoHwDecode = (vendors, fluide = true) => {
  const v = (vendors || []).filter(x => x === GPU_INTEL || x === GPU_NVIDIA || x === GPU_AMD);
  return v.length > 0 && v.every(x => x === GPU_INTEL || (fluide && x === GPU_NVIDIA));
};

/** Ancien choix fait à la main, contraire au choix automatique : oublié UNE seule fois (réglage hwDecodeRevu) ; refait ensuite dans le menu,
 *  il est gardé. HP (puce Intel) : « processeur » resté un mois saturait le PC. Lenovo (NVIDIA), 24/12 : « carte graphique » figeait toutes
 *  les vidéos jusqu'à 30 s, aucune par le processeur. Modifie settings ; rend le choix oublié (true / false), sinon null. */
export function forgetOldChoice(settings, vendors, fluide = true) {
  if (typeof settings.hwDecode !== 'boolean' || settings.hwDecodeRevu || !vendors?.length) return null;
  settings.gpuVendors = vendors; settings.hwDecodeRevu = true;
  const old = settings.hwDecode; if (old === autoHwDecode(vendors, fluide)) return null;
  if (old && !vendors.includes(GPU_NVIDIA)) return null;                      // AMD : gel jamais constaté, le choix fait à la main est respecté
  delete settings.hwDecode; return old;
}
