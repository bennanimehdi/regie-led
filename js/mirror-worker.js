/* Fil séparé du miroir de la sortie (voir mirror.js) : compresse la petite image et l'envoie à la régie, sans faire attendre le mur. */
const bc = new BroadcastChannel('regie-led-miroir');
let cv = null;
onmessage = async e => {
  const b = e.data;
  try {
    if (!cv || cv.width !== b.width || cv.height !== b.height) cv = new OffscreenCanvas(b.width, b.height);
    cv.getContext('2d', { alpha: false }).drawImage(b, 0, 0);
    bc.postMessage({ blob: await cv.convertToBlob({ type: 'image/jpeg', quality: 0.85 }) });
  } catch { /* image suivante */ } finally { b.close(); postMessage(1); }
};
