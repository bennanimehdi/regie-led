/* Régie LED — formats vidéo que CET ordinateur sait vraiment lire. Testé dans tests/formats.test.js.
 * Lenovo, 25/12 : sans la carte graphique, le navigateur n'a aucun décodeur H.265. La vidéo restait noire sur le mur, sans un mot. */
const ASK = { h264: 'video/mp4; codecs="avc1.640033"', hevc: 'video/mp4; codecs="hvc1.1.6.L153.B0"', vp9: 'video/mp4; codecs="vp09.00.51.08"', vp8: 'video/webm; codecs="vp8"', av1: 'video/mp4; codecs="av01.0.12M.08"' };
export const FORMAT_NAMES = { hevc: 'H.265', prores: 'ProRes', vp9: 'VP9', vp8: 'VP8', av1: 'AV1', mpeg4: 'MPEG-4', mpeg2video: 'MPEG-2', mjpeg: 'MJPEG', dnxhd: 'DNxHD', hap: 'HAP', qtrle: 'Animation QuickTime', wmv3: 'WMV', vc1: 'WMV' };
export const formatName = c => FORMAT_NAMES[c] || String(c || 'inconnu').toUpperCase();

/** Codecs lus ici : { h264: true, hevc: false… }. supported(type) = question au navigateur. */
export const readableCodecs = supported => Object.fromEntries(Object.entries(ASK).map(([c, t]) => { try { return [c, !!supported(t)]; } catch { return [c, c === 'h264']; } }));
/** Ce codec (nom donné par ffmpeg) sera-t-il lu ? Un codec que le navigateur ne connaît pas du tout (ProRes, DNxHD, HAP…) : non. Inconnu : on ne dit rien. */
export const canRead = (codec, table) => !codec || table?.[codec] === true;

/** Vidéos de la médiathèque que cet ordinateur ne peut pas lire et qui n'ont pas encore de copie. heavy = liste du serveur (optimise.js). */
export const unreadable = (heavy, table, names) => (table ? (heavy || []).filter(h => !canRead(h.codec, table) && names.has(h.name)) : []);
