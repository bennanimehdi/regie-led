/* Régie LED — Windows : qui décode les vidéos, la carte graphique ou le processeur ? Calcul pur, testé dans tests/decodage.test.js. */
export const GPU_INTEL = 0x8086, GPU_NVIDIA = 0x10de, GPU_AMD = 0x1002;

/** Choix automatique : carte graphique seulement si l'ordinateur n'a QUE des puces Intel ; processeur avec une NVIDIA ou une AMD. */
export const autoHwDecode = vendors => {
  const v = (vendors || []).filter(x => x === GPU_INTEL || x === GPU_NVIDIA || x === GPU_AMD);
  return v.length > 0 && v.every(x => x === GPU_INTEL);
};

/** Ancien choix fait à la main, contraire au choix automatique : oublié UNE seule fois (réglage hwDecodeRevu) ; refait ensuite dans le menu,
 *  il est gardé. HP (puce Intel) : « processeur » resté un mois saturait le PC. Lenovo (NVIDIA), 24/12 : « carte graphique » figeait toutes
 *  les vidéos jusqu'à 30 s, aucune par le processeur. Modifie settings ; rend le choix oublié (true / false), sinon null. */
export function forgetOldChoice(settings, vendors) {
  if (typeof settings.hwDecode !== 'boolean' || settings.hwDecodeRevu || !vendors?.length) return null;
  settings.gpuVendors = vendors; settings.hwDecodeRevu = true;
  const old = settings.hwDecode; if (old === autoHwDecode(vendors)) return null;
  if (old && !vendors.includes(GPU_NVIDIA)) return null;                      // AMD : gel jamais constaté, le choix fait à la main est respecté
  delete settings.hwDecode; return old;
}
