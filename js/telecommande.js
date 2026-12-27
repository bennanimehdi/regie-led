/* Régie LED — page de la télécommande (téléphone, tablette), servie par remote.js.
 * Elle n'invente rien : elle montre l'état envoyé par la régie et lui envoie des ordres PRÉCIS (« mets à la sortie », « éteins »),
 * jamais « bascule » — avec un Wi-Fi lent, deux appuis ne peuvent donc pas s'annuler. Liaison perdue : les boutons sont bloqués. */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const HOLD = 400, SILENT = 5000, MOVE = 12;
const clean = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* navigation privée */ } } };

let key = clean(decodeURIComponent(location.hash.slice(1))) || store.get('regieCle') || '';
let st = null, regie = false, seen = -1e9, offset = null, run = 0, ctl = null, locked = false, scene = null, drawn = '', lastMsg = null, wait = '', press = null;
let tv = store.get('regieEcrans') !== '0', full = null;      // mini écrans affichés ? lequel en grand ?
const thumbs = new Map();                                  // clip → { m, url }
const online = () => regie && st && performance.now() - seen < SILENT;

let noteT; function note(t, err) { const n = $('#note'); n.textContent = t; n.className = 'on' + (err ? ' err' : ''); clearTimeout(noteT); noteT = setTimeout(() => { n.className = ''; }, err ? 4500 : 2500); }
function login(err) { $('#login').hidden = false; $('#login-err').textContent = err || ''; $('#code').focus(); }
$('#login').addEventListener('submit', e => { e.preventDefault(); key = clean($('#code').value); $('#login').hidden = true; connect(); });

/* ---------- liaison ---------- */
async function connect() {
  const me = ++run; ctl?.abort(); const c = ctl = new AbortController(); offset = null; seen = -1e9;
  const guard = setTimeout(() => c.abort(), SILENT);       // celui-ci seulement : un ancien délai ne doit pas couper une liaison revenue
  try {
    const r = await fetch('/api/etat', { headers: { 'X-Cle': key }, signal: c.signal, cache: 'no-store' }); clearTimeout(guard);
    if (me !== run) return;
    if (r.status === 401) { const err = key && 'Code refusé. Il a peut-être été changé dans la régie.'; key = ''; store.set('regieCle', ''); return login(err); }      // sans code (première visite) : la régie refuse, on le demande
    if (r.status === 429) return login('Trop d\'essais : attends une minute.');
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'refus');
    store.set('regieCle', key); history.replaceState(null, '', '#' + key);       // l'adresse gardée sur l'écran d'accueil contient le code
    $('#login').hidden = true;
    const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { value, done } = await rd.read(); if (done || me !== run) break;
      buf += dec.decode(value, { stream: true });
      let i; while ((i = buf.indexOf('\n')) >= 0) { receive(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); }
    }
  } catch { /* coupure : nouvel essai ci-dessous */ } finally { clearTimeout(guard); }
  if (me === run) { seen = -1e9; status(); setTimeout(() => { if (me === run) connect(); }, 1000); }
}
function receive(m) {
  const t = performance.now(); seen = t; regie = m.regie;
  offset = offset === null ? m.now - t : Math.max(offset, m.now - t);       // le message le plus rapide donne l'heure la plus juste
  if (m.etat) {
    const first = !st; st = m.etat; wait = '';
    if (first) lastMsg = st.msg?.n ?? 0;
    if (st.msg && st.msg.n !== lastMsg) { lastMsg = st.msg.n; note(st.msg.t, st.msg.err); }
    draw();
  }
  status();
}
setInterval(() => { if (key && run && $('#login').hidden && seen > 0 && performance.now() - seen > SILENT) connect(); status(); }, 500);
document.addEventListener('visibilitychange', () => { if (!document.hidden && key && performance.now() - seen > 2500) connect(); });

function status() {
  const on = online(), link = performance.now() - seen < SILENT, low = st?.marge && st.marge.level !== 'ok';
  screens(); document.body.classList.toggle('off', !on);
  document.body.classList.toggle('ok', !!on && !!st?.sortie && !low); document.body.classList.toggle('warn', !!on && (!st?.sortie || !!low));
  $('#name').textContent = st?.show || 'Régie LED';
  $('#status').textContent = !link ? 'DÉCONNECTÉE — le mur continue, la régie aussi' : !regie ? 'La régie ne répond pas (fermée, ou une question y attend)' : !st ? 'Chargement…' : !st.sortie ? 'Connectée · sortie fermée' : low ? `Saccades possibles : ${st.marge.label}` : `Connectée · ${st.prep ? 'mode Préparation' : 'en direct'}`;
}
async function order(o, mark) {
  if (!online()) return note('Pas de liaison avec la régie.', true);
  wait = mark || ''; paint();
  const c = new AbortController(), tm = setTimeout(() => c.abort(), 3000);
  try {
    const r = await fetch('/api/ordre', { method: 'POST', headers: { 'X-Cle': key, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...o, t: performance.now() + offset }), signal: c.signal });
    if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => ({}))).error || 'Refusé'), { clear: true });
    r.arrayBuffer().catch(() => {});                        // réponse lue même si elle ne sert pas : sinon elle reste en mémoire
  } catch (e) { wait = ''; paint(); note(e.clear ? e.message : 'Pas de réponse : regarde le mur avant de réappuyer.', true); } finally { clearTimeout(tm); }
  setTimeout(() => { if (wait === mark) { wait = ''; paint(); } }, 1500);
}

/* ---------- mini écrans : Préparation et Sortie en direct ---------- */
const shots = { sortie: { n: 0, at: -1e9, url: '', busy: false }, prep: { n: 0, at: -1e9, url: '', busy: false } };
const wanted = v => tv && !document.hidden && online() && (v === 'sortie' ? full !== 'prep' || st.pareil : st.prep && !st.pareil && full !== 'sortie');
/** Une image à la fois : la suivante n'est demandée qu'une fois celle-ci arrivée. */
async function watch(v) {
  const s = shots[v]; if (s.busy) return; s.busy = true;
  try {
    while (wanted(v)) {
      const c = new AbortController(), tm = setTimeout(() => c.abort(), 5000);
      const r = await fetch(`/api/image/${v}?n=${s.n}`, { headers: { 'X-Cle': key }, signal: c.signal, cache: 'no-store' });
      if (r.status === 200) {
        const b = await r.blob(), old = s.url; s.n = +r.headers.get('X-N'); s.at = performance.now(); s.url = URL.createObjectURL(b);
        const els = v === 'sortie' ? [['sortie', 1], ['prep', st.pareil]] : [['prep', !st.pareil]];
        for (const [id, ok] of els) if (ok) $(`#scr-${id} img`).src = s.url;
        if (old) setTimeout(() => URL.revokeObjectURL(old), 1000);
      } else if (r.status !== 204) { clearTimeout(tm); break; }
      clearTimeout(tm);
    }
  } catch { /* coupure : repris par screens() */ } finally { s.busy = false; }
}
function screens() {
  const on = tv && !!st; $('#view').hidden = !on; $('#tv').style.opacity = tv ? 1 : .45; if (!on) return;
  if (!st.prep && full === 'prep') full = null;
  for (const id of ['prep', 'sortie']) {
    const el = $('#scr-' + id), s = shots[id === 'prep' && !st.pareil ? 'prep' : 'sortie'], old = performance.now() - s.at > 3500;
    el.hidden = (id === 'prep' && !st.prep) || (full && full !== id); el.classList.toggle('full', full === id || (id === 'sortie' && !st.prep)); el.classList.toggle('stale', old || !online());
    const t = !online() ? 'Déconnectée' : old ? (s.url ? 'Image figée' : 'Image en attente…') : id === 'sortie' && !st.sortie ? 'Sortie fermée : rien sur le mur' : id === 'sortie' && st.noir ? 'NOIR' : id === 'sortie' && st.mire ? 'MIRE' : st.fige ? 'Vidéos figées ici, pas sur le mur' : '';
    if (el.lastElementChild.textContent !== t) el.lastElementChild.textContent = t;
  }
  if (wanted('sortie')) watch('sortie');
  if (wanted('prep')) watch('prep');
}

/* ---------- affichage ---------- */
function clipHtml(id) {
  const c = st.clips[id]; if (!c) return '';
  const bg = c.a ? ` style="background:linear-gradient(135deg, ${esc(c.a)}, ${esc(c.b)})"` : c.col ? ` style="color:${esc(c.col)}"` : '';
  return `<button class="clip" data-tap="clip" data-id="${esc(id)}"><span class="th" data-th="${esc(id)}"${bg}>${esc(c.x || '')}</span><span class="nm">${esc(c.n)}</span></button>`;
}
function draw() {
  if (!st.scenes.some(s => s.id === scene)) scene = st.sceneId;
  const shape = JSON.stringify([st.show, st.scenes, st.clips, st.quick, st.zones, st.liveScene, st.prep, scene]);
  if (shape !== drawn) {
    drawn = shape;
    const sc = st.scenes.find(s => s.id === scene), rows = (sc?.rows || []).filter(r => r.c.some(Boolean)), at = $('.table')?.scrollLeft || 0;
    const n = Math.max(0, ...rows.map(r => r.c.findLastIndex(Boolean) + 1)), cols = [...Array(n).keys()];      // même disposition que l'ordinateur : calques en lignes, colonnes alignées
    $('#main').innerHTML = (st.quick.length ? `<h2>Accès rapide</h2><div class="q">${st.quick.map(id => `<div>${clipHtml(id)}${st.zones.length > 1 ? `<select data-zone="${esc(id)}" aria-label="Zone"><option value="all">Toute l'image</option>${st.zones.map(z => `<option value="${esc(z.id)}"${st.clips[id]?.z === z.id ? ' selected' : ''}>${esc(z.n)}</option>`).join('')}</select>` : ''}</div>`).join('')}</div>` : '')
      + (st.scenes.length > 1 ? `<h2>Scènes</h2><div class="chips">${st.scenes.map(s => `<button class="chip${s.id === scene ? ' on' : ''}${s.id === st.liveScene ? ' air' : ''}" data-tap="scene" data-id="${esc(s.id)}">${esc(s.n)}</button>`).join('')}</div>` : '')
      + (rows.length ? `<h2>Calques</h2><div class="table"><div class="grid" style="--n:${n}"><span class="ly"></span>${cols.map(i => rows.some(r => r.c[i]) ? `<button class="col" data-tap="colonne" data-n="${i}" aria-label="Colonne ${i + 1}">▶ ${i + 1}</button>` : '<span></span>').join('')}${rows.map(r => `<span class="ly">${esc(r.n)}</span>${cols.map(i => (r.c[i] && clipHtml(r.c[i])) || '<span class="hole"></span>').join('')}`).join('')}</div></div>` : '<p class="empty">Aucun clip dans cette scène. Ajoute-les dans la régie.</p>');
    if (at && $('.table')) $('.table').scrollLeft = at;
    fillThumbs();
  }
  const next = st.cues[st.cue + 1];
  $('#bar').hidden = false;
  const bar = `<div>${st.cues.length ? `<button data-tap="precedent" aria-label="Précédent"${st.cue > 0 ? '' : ' disabled'}>◀</button><button class="next" data-tap="suivant">SUIVANT ▶<small>${esc(next ?? 'fin du conducteur')}</small></button>` : ''}${st.prep ? `<button class="take${st.pending ? ' pending' : ''}" data-tap="envoyer" style="flex:2">ENVOYER<small>à la sortie</small></button>` : ''}</div>
    <div><button class="black${st.noir ? ' on' : ''}" data-tap="noir">NOIR<small>${st.noir ? 'appuie pour rallumer' : 'coupe l\'image'}</small></button><button class="stop" data-tap="stop">■ ARRÊTER<small>garde appuyé</small></button><button data-tap="probleme" style="flex:.7">⚑<small>Problème</small></button></div>`;
  if ($('#bar').dataset.h !== bar) { $('#bar').innerHTML = bar; $('#bar').dataset.h = bar; }
  paint();
}
function paint() {
  if (!st) return;
  for (const el of document.querySelectorAll('.clip')) {
    const id = el.dataset.id, live = st.live.includes(id);
    el.classList.toggle('live', live); el.classList.toggle('staged', !live && st.staged.includes(id)); el.classList.toggle('sent', wait === id);
  }
}
async function fillThumbs() {
  for (const [id, c] of Object.entries(st.clips)) {
    if (!c.m) continue;
    let t = thumbs.get(id);
    if (t?.m !== c.m) {
      try {
        const r = await fetch('/api/mini/' + id, { headers: { 'X-Cle': key } }); if (!r.ok) continue;
        if (t) URL.revokeObjectURL(t.url);
        t = { m: c.m, url: URL.createObjectURL(await r.blob()) }; thumbs.set(id, t);
      } catch { continue; }
    }
    for (const el of document.querySelectorAll(`[data-th="${CSS.escape(id)}"]`)) { el.style.backgroundImage = `url(${t.url})`; el.textContent = ''; }
  }
}

/* ---------- gestes ---------- */
function act(d, long) {
  const k = d.tap;
  if (k === 'verrou') {
    if (locked && !long) return note('Garde le cadenas appuyé pour déverrouiller.');
    locked = !locked; document.body.classList.toggle('locked', locked); $('#lock').textContent = locked ? '🔒' : '🔓';
    return note(locked ? 'Écran verrouillé : tu peux ranger le téléphone.' : 'Déverrouillé.');
  }
  if (k === 'ecrans') { tv = !tv; store.set('regieEcrans', tv ? '1' : '0'); return screens(); }
  if (k === 'agrandir') { full = full || !st.prep ? null : d.id; return screens(); }
  if (locked) return note('Écran verrouillé : garde le cadenas appuyé.');
  if (k === 'scene') { scene = d.id; return draw(); }
  if (!online()) return note('Pas de liaison avec la régie.', true);
  if (k === 'clip') {
    const a = st.live.includes(d.id) ? 'eteindre' : long || !st.prep ? 'sortie' : st.staged.includes(d.id) ? 'retirer' : 'prep';
    return order({ c: 'clip', id: d.id, a }, d.id);
  }
  if (k === 'colonne') return order({ c: 'colonne', scene, n: +d.n, a: long || !st.prep ? 'sortie' : 'prep' });
  if (k === 'stop') return long ? order({ c: 'stop', a: 'sortie' }) : note('Garde appuyé pour tout arrêter sur le mur.');
  if (k === 'noir') return order({ c: 'noir', on: !st.noir });
  if (k === 'suivant' || k === 'precedent') return order({ c: k, de: st.cue });
  if (k === 'envoyer' || k === 'probleme') return order({ c: k });
}
const drop = () => { if (press) clearTimeout(press.timer); press = null; };
document.addEventListener('pointerdown', e => {
  const el = e.target.closest?.('[data-tap]');
  if (!el || el.disabled || press || (e.pointerType === 'mouse' && e.button)) return;
  const p = press = { id: e.pointerId, x: e.clientX, y: e.clientY, d: { ...el.dataset } };
  p.timer = setTimeout(() => { if (press !== p) return; p.long = true; navigator.vibrate?.(30); act(p.d, true); }, HOLD);
});
document.addEventListener('pointermove', e => { if (press?.id === e.pointerId && !press.long && Math.hypot(e.clientX - press.x, e.clientY - press.y) > MOVE) drop(); });
document.addEventListener('pointerup', e => { if (press?.id !== e.pointerId) return; const p = press; drop(); if (!p.long) act(p.d, false); });
document.addEventListener('pointercancel', e => { if (press?.id === e.pointerId) drop(); });
document.addEventListener('contextmenu', e => { if (!e.target.closest?.('input')) e.preventDefault(); });
document.addEventListener('change', e => { const id = e.target.dataset?.zone; if (!id) return; if (locked) { drawn = ''; draw(); return note('Écran verrouillé : garde le cadenas appuyé.'); } order({ c: 'zone', id, zone: e.target.value }); });
connect();
