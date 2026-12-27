/* Fil séparé de l'image de secours (relief.js) : relit la photo hors de la fenêtre de sortie, sans la faire attendre. Pixels bruts, pas un JPEG : chaque
 * image compressée (Blob) restait dans le processus principal du navigateur, + 1,5 Go par heure avec deux sorties (Mac, 25/12). */
let cv = null, x = null;
onmessage = e => {
  const { b, at, sig } = e.data;
  try {
    if (!cv || cv.width !== b.width || cv.height !== b.height) { cv = new OffscreenCanvas(b.width, b.height); x = cv.getContext('2d', { alpha: false, willReadFrequently: true }); }
    x.drawImage(b, 0, 0);
    const image = x.getImageData(0, 0, b.width, b.height);
    postMessage({ at, sig, image }, [image.data.buffer]);
  } catch { cv = null; postMessage({}); } finally { b.close(); }
};
