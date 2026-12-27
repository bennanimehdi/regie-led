/* Fil séparé du miroir de la sortie (voir mirror.js) : relit la petite image et l'envoie à la régie, sans faire attendre le mur.
 * Pixels bruts et non JPEG : un Blob toutes les 80 ms vivait dans le processus principal, que rien ne pressait de les effacer. */
const bc = new BroadcastChannel('regie-led-miroir');
let cv = null;
onmessage = e => {
  const b = e.data;
  try {
    if (!cv || cv.width !== b.width || cv.height !== b.height) cv = new OffscreenCanvas(b.width, b.height);
    const x = cv.getContext('2d', { alpha: false, willReadFrequently: false }); x.drawImage(b, 0, 0);
    bc.postMessage({ px: x.getImageData(0, 0, b.width, b.height).data.buffer, w: b.width, h: b.height });
  } catch { /* image suivante */ } finally { b.close(); postMessage(1); }
};
