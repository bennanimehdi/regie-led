/* Régie LED — côté régie de la télécommande Wi-Fi (voir remote.js) : envoie l'état des boutons et les miniatures, reçoit les ordres,
 * et dessine le panneau « Télécommande » des Réglages. Rien ne tourne tant que la télécommande n'est pas activée. */
import { qrSvg } from './qr.js';
import { lu } from './lu.js';

const API = '/api/telecommande', W = 240, H = 135, VIEW_W = 400;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const post = (p, body) => fetch(API + p, { method: 'POST', body });
const envoi = (p, body) => post(p, body).then(r => lu(r, true));         // envoi répété : la réponse ne sert pas

/** deps : { state(), order(o), thumbOf(clipId) → { key, load() → <img> } | null, toast, log, panel() → élément } */
export function initRemoteHost(deps) {
  let images = false, info = null, es = null, phones = 0, last = '', sending = false, thumbing = false, ip = '';
  const minis = new Map();                                 // clip → clé de la miniature déjà envoyée ('' = impossible)

  async function push(force) {
    if (!es || es.readyState !== 1 || sending || (!phones && !force)) return;
    const s = deps.state();
    for (const [id, c] of Object.entries(s.clips)) { const k = minis.get(id); if (k && k[0] !== '!') c.m = k; }
    const txt = JSON.stringify(s); if (txt === last) return;
    sending = true;
    try { if ((await envoi('/etat', txt)).ok) last = txt; } catch { /* serveur occupé : au prochain passage */ } finally { sending = false; }
  }
  /** Miniatures : une à la fois, et seulement si un téléphone regarde. */
  async function pumpThumbs() {
    if (thumbing || !phones || !es) return;
    thumbing = true;
    try {
      for (const id of Object.keys(deps.state().clips)) {
        const t = deps.thumbOf(id), old = minis.get(id); if (!t || old === t.key || old === '!' + t.key) continue;
        try {
          const img = await t.load(), cv = document.createElement('canvas'); cv.width = W; cv.height = H;
          const k = Math.max(W / img.naturalWidth, H / img.naturalHeight), w = img.naturalWidth * k, h = img.naturalHeight * k;
          cv.getContext('2d').drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
          const blob = await new Promise(ok => cv.toBlob(ok, 'image/jpeg', 0.75));
          if (!blob || !(await envoi('/mini?id=' + encodeURIComponent(id), blob)).ok) throw new Error('refusée');
          minis.set(id, t.key);
        } catch { minis.delete(id); if (es?.readyState === 1) minis.set(id, '!' + t.key); }
      }
    } finally { thumbing = false; }
  }
  const listen = () => {
    if (es) return;
    // 127.0.0.1 au lieu de localhost : Chrome limite à 6 les connexions par adresse, et les vidéos en ont besoin.
    es = new EventSource(`http://127.0.0.1:${location.port}${API}/ordres`);
    es.onopen = () => { last = ''; minis.clear(); push(true); };
    es.onmessage = e => {
      const o = JSON.parse(e.data);
      if (o.c === 'remplacee') { stop(); return deps.toast('La télécommande est passée à une autre fenêtre de la régie.'); }
      if (o.c === 'telephones') {
        if (o.n !== phones) { deps.log({ telephones: o.n }); if (o.n > phones) deps.toast('📱 Télécommande connectée.'); else if (!o.n) deps.toast('📱 Télécommande déconnectée.'); }
        phones = o.n; last = ''; push(true); pumpThumbs(); return render();
      }
      if (o.c === 'images') { images = o.on; return; }
      const { at, ...todo } = o;                           // régie bloquée un moment (fenêtre de question) : les ordres accumulés ne partent pas d'un coup
      if (Date.now() - at > 3000) { deps.log({ ...todo, ignore: 'trop tard' }); return deps.toast('Un appui du téléphone est arrivé trop tard : ignoré.'); }
      deps.log(todo); deps.order(todo); push(true);
    };
  };
  const stop = () => { es?.close(); es = null; phones = 0; images = false; };
  /* Mini écran du téléphone : petite copie de ce que la régie vient de dessiner (la fenêtre de sortie n'est jamais sollicitée). */
  const views = {};
  function frame(v, draw, now, every) {
    const s = views[v] ||= { at: 0, sent: 0, size: 0, busy: false, big: document.createElement('canvas'), cv: document.createElement('canvas') };
    if (s.busy || now - s.at < every) return;
    s.at = now; s.busy = true; draw(s.big);
    const k = Math.min(1, VIEW_W / s.big.width), w = Math.max(2, Math.round(s.big.width * k)), h = Math.max(2, Math.round(s.big.height * k));
    if (s.cv.width !== w || s.cv.height !== h) { s.cv.width = w; s.cv.height = h; }
    s.cv.getContext('2d').drawImage(s.big, 0, 0, w, h);
    s.cv.toBlob(async b => {
      try { if (b && (b.size !== s.size || now - s.sent > 900)) { s.size = b.size; s.sent = now; await envoi('/image?v=' + v, b); } } catch { /* image suivante */ } finally { s.busy = false; }      // image fixe : une par seconde suffit
    }, 'image/jpeg', 0.6);
  }
  setInterval(() => { if (es?.readyState === 1) envoi('/vivant').catch(() => {}); }, 1000);      // sans ce signe de vie, le téléphone se bloque
  setInterval(() => push(), 200); setInterval(pumpThumbs, 3000);

  async function refresh(body) {
    try {
      const r = await (body ? post('', JSON.stringify(body)) : fetch(API)); if (!r.ok) throw new Error('HTTP ' + r.status);
      info = await r.json(); if (info.on && info.port) listen(); else stop();
    } catch { info = { on: false, error: 'Le serveur local ne répond pas.', adresses: [] }; }
    render();
  }
  function html() {
    if (!info) return '<p class="note keep">…</p>';
    const on = info.on && info.port, list = info.adresses || []; if (!list.some(a => a.ip === ip)) ip = list[0]?.ip || '';
    const url = ip && `http://${ip}:${info.port}/`;
    return `<label class="chk"><input type="checkbox" id="rc-on"${info.on ? ' checked' : ''}> Autoriser la télécommande (téléphone, tablette)</label>
      ${info.error ? `<p class="note keep rc-err">${esc(info.error)}</p>` : ''}
      ${!on ? '<p class="note keep">Lance tes clips, « Suivant » ou le noir depuis ton téléphone. Rien à installer : un QR code à scanner.</p>' : !url ? '<p class="note keep rc-err">Cet ordinateur n\'est sur aucun réseau : connecte-le au Wi-Fi ou branche un câble réseau.</p>' : `
      <div class="rc">${qrSvg(url + '#' + info.key)}<div>
        <p class="note keep"><b>1.</b> Mets le téléphone sur le <b>même Wi-Fi</b> que cet ordinateur.<br><b>2.</b> Scanne le code avec l'appareil photo.</p>
        <p class="note keep">Ou tape : <b class="rc-url">${esc(url)}</b><br>Code : <b class="rc-key">${esc(info.key.slice(0, 4))} ${esc(info.key.slice(4))}</b></p>
        ${list.length > 1 ? `<label class="f"><span>Réseau</span><select id="rc-ip">${list.map(a => `<option value="${a.ip}"${a.ip === ip ? ' selected' : ''}>${esc(a.name)} · ${a.ip}</option>`).join('')}</select></label>` : ''}
        <p class="note keep" id="rc-n">${phones ? `<b class="rc-ok">● ${phones} télécommande${phones > 1 ? 's' : ''} connectée${phones > 1 ? 's' : ''}</b>` : 'Aucune télécommande connectée.'}</p>
        <button class="btn sm" id="rc-new" title="L'ancien code ne marche plus : toutes les télécommandes sont déconnectées">Changer le code</button></div></div>
      <p class="note keep">Ne montre ce code qu'à ton équipe : il permet de commander le mur. Pour un show, préfère ton propre routeur au Wi-Fi de la salle.</p>`}`;
  }
  function render() { const p = deps.panel(); if (p) p.innerHTML = html(); }
  document.addEventListener('change', e => {
    if (e.target.id === 'rc-on') refresh({ on: e.target.checked });
    if (e.target.id === 'rc-ip') { ip = e.target.value; render(); }
  });
  document.addEventListener('click', e => { if (e.target.id === 'rc-new') refresh({ nouveauCode: true }); });
  refresh();
  return { html, refresh, frame, watching: () => images };
}
