/* Régie LED — Scène 3D : les zones de la composition posées dans l'espace, à leur taille réelle, avec l'image en direct.
 * Chaque zone (écran central, latéraux, bande…) devient un écran en mètres : position x (gauche-droite), hauteur du bas au sol,
 * profondeur z (+ = vers le public), angle (tourné vers la droite si +) et inclinaison (penché vers le bas si +).
 * Taille : celle saisie dans Mapping (« Taille exacte depuis le pitch LED »), sinon pixels × pitch (3,9 mm par défaut), modifiable ici.
 * Positions dans show.stage3d.screens[zoneId] = {x, y, z, rot, tilt, w?, h?} ; une zone sans position est placée comme dans la
 * composition (donc au départ tout est collé comme sur l'image), et « Écarter les écrans » les sépare.
 * Rendu WebGL2 autonome ; l'image de chaque écran vient du moteur de la régie (present('zone')), comme l'aperçu d'une sortie zone.
 * Ce n'est qu'un aperçu : rien ici ne change ce qui part vers le mur LED. */

import { shapeGroups } from './model.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DEF_PITCH = 3.9, TEX_MAX = 512, R2D = 180 / Math.PI;
const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
const round = (v, n = 2) => Math.round(v * 10 ** n) / 10 ** n;

const VS = `#version 300 es
in vec3 a_pos; in vec2 a_uv; uniform mat4 u_mvp; out vec2 v_uv;
void main() { v_uv = a_uv; gl_Position = u_mvp * vec4(a_pos, 1.0); }`;
const FS = `#version 300 es
precision mediump float;
in vec2 v_uv; uniform sampler2D u_tex; uniform sampler2D u_maskTex; uniform int u_useTex; uniform int u_mask; uniform vec4 u_col; out vec4 o;
void main() {
  if (u_mask == 1 && texture(u_maskTex, v_uv).r < 0.5) discard;          // écran en forme (losange, cercle…) : rien hors de la forme
  if (u_useTex == 1) o = gl_FrontFacing ? vec4(texture(u_tex, v_uv).rgb, 1.0) : vec4(0.07, 0.075, 0.09, 1.0);   // dos de l'écran : structure sombre
  else o = u_col;
}`;

/* ---------- maths (matrices colonne par colonne, comme WebGL) ---------- */
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mulS = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
function mul4(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
function perspective(fovy, asp, n, f) {
  const t = 1 / Math.tan(fovy / 2), o = new Float32Array(16);
  o[0] = t / asp; o[5] = t; o[10] = (f + n) / (n - f); o[11] = -1; o[14] = 2 * f * n / (n - f);
  return o;
}
function lookAt(eye, at, up) {
  const z = norm(sub(eye, at)), x = norm(cross(up, z)), y = cross(z, x);
  return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
}
/** Repère d'un écran : axes (largeur, hauteur, normale) unitaires, après angle (autour de la verticale) puis inclinaison. */
function axes(rot, tilt) {
  const a = rot / R2D, t = tilt / R2D, ca = Math.cos(a), sa = Math.sin(a), ct = Math.cos(t), st = Math.sin(t);
  return { ax: [ca, 0, -sa], ay: [st * sa, ct, st * ca], an: [ct * sa, -st, ct * ca] };
}
const model = (c, ax, ay, an, w, h) => new Float32Array([ax[0] * w, ax[1] * w, ax[2] * w, 0, ay[0] * h, ay[1] * h, ay[2] * h, 0, an[0], an[1], an[2], 0, c[0], c[1], c[2], 1]);

export function initStage3d(ctx) {
  const root = ctx.root;
  const show = () => ctx.show();
  const $ = s => root.querySelector(s);
  let gl = null, prog = null, bufs = null, built = false, selId = null, drag = null, raf = 0, lastEng = null, shooting = false;
  const texs = new Map();                                           // zoneId → texture WebGL
  const masks = new Map();                                          // zoneId → {sig, tex, loop} : masque + contour d'un écran en forme
  const scratch = document.createElement('canvas'), sctx = scratch.getContext('2d');
  const cam = { target: [0, 2, 0], dist: 14, yaw: 0, pitch: 0.12, fov: 50 / R2D };
  let camSet = false;

  /* ---------- données ---------- */
  const st3 = () => (show().stage3d ||= { screens: {} });
  const zones = () => show().slices.filter(z => z.on);
  /** Taille réelle de la zone (m) d'après le mapping : largeur/hauteur saisies, sinon pixels × pitch. */
  function mapSize(z) {
    // Toujours depuis les pixels actuels de la zone : la largeur saisie dans Mapping (z.pw) peut ne plus correspondre si la zone a été
    // redimensionnée ensuite (aimant, poignées). Ex. : 4 m saisis puis zone ramenée à 894 px → l'écran 3D faisait 4 m au lieu de 3,49 m
    // et chevauchait ses voisins alors qu'ils étaient collés dans la composition.
    const p = z.pitch > 0 ? z.pitch : show().pitch > 0 ? show().pitch : DEF_PITCH;
    return { w: z.src.w * p / 1000, h: z.src.h * p / 1000, pitch: p };
  }
  /** Position par défaut : comme dans la composition (même échelle que la taille), le bas de l'image à 1 m du sol. */
  function defaultPos(z) {
    const s = show(), { pitch } = mapSize(z), k = pitch / 1000;
    return { x: round((z.src.x + z.src.w / 2 - s.comp.w / 2) * k), y: round(1 + (s.comp.h - z.src.y - z.src.h) * k), z: 0, rot: 0, tilt: 0 };
  }
  /** État complet d'un écran : position enregistrée, sinon par défaut ; taille enregistrée, sinon celle du mapping. */
  function scr(z) {
    const e = st3().screens[z.id], d = e || defaultPos(z), m = mapSize(z);
    return { x: num(d.x), y: num(d.y), z: num(d.z), rot: num(d.rot), tilt: num(d.tilt), w: e?.w > 0 ? e.w : m.w, h: e?.h > 0 ? e.h : m.h, ownSize: !!(e?.w > 0) };
  }
  function setScr(z, patch) {
    const s = st3(), cur = scr(z), e = s.screens[z.id] || { x: cur.x, y: cur.y, z: cur.z, rot: cur.rot, tilt: cur.tilt };
    Object.assign(e, patch); s.screens[z.id] = e;
  }
  const geo = z => {
    const s = scr(z), { ax, ay, an } = axes(s.rot, s.tilt);
    return { s, ax, ay, an, c: add([s.x, s.y, s.z], mulS(ay, s.h / 2)) };     // y = bas de l'écran : le centre est h/2 plus haut le long de l'écran
  };

  /* ---------- interface ---------- */
  function render() {
    if (!built || !$('#s3-view')) build();
    renderSide();
  }
  function build() {
    root.innerHTML = `
      <div class="map-top s3-top">
        <span class="s3-title">Vue réelle de tes écrans</span>
        <div class="s3-cams"><span>Caméra</span><button class="btn sm" data-cam="public">Public</button><button class="btn sm" data-cam="34">3/4</button><button class="btn sm" data-cam="side">Côté</button><button class="btn sm" data-cam="top">Dessus</button></div>
        <div class="s3-acts"><button class="btn sm gold" data-act="spread" title="Sépare les écrans en gardant leur ordre de gauche à droite : 1 m d'espace entre chacun">⟷ Écarter les écrans</button>
          <button class="btn sm" data-act="compo" title="Remet tous les écrans collés, exactement comme dans la composition">Disposer comme la composition</button>
          <button class="btn sm" data-act="shot" title="Enregistre une image de cette vue (pour montrer le rendu au client)">⤓ Image</button></div>
      </div>
      <div class="s3-body">
        <div class="s3-view" id="s3-view"><canvas id="s3-canvas"></canvas><div class="s3-labels" id="s3-labels"></div>
          <div class="s3-help">Glisser un écran : le déplacer au sol · <kbd>Maj</kbd> + glisser : le monter / descendre · glisser dans le vide : tourner autour · clic droit ou <kbd>Alt</kbd> + glisser : décaler la vue · molette : zoom</div></div>
        <aside class="panel s3-side" id="s3-side"></aside>
      </div>`;
    built = true;
    initGL();
    bind();
    if (!camSet) fitCam('public');
  }
  function renderSide() {
    const side = $('#s3-side'); if (!side) return;
    const zs = zones();
    if (!zs.some(z => z.id === selId)) selId = zs[0]?.id || null;
    const z = zs.find(x => x.id === selId);
    const list = zs.map(x => `<li class="${x.id === selId ? 'sel' : ''}" data-id="${esc(x.id)}"><span>${esc(x.name)}</span><small>${round(scr(x).w)} × ${round(scr(x).h)} m</small></li>`).join('');
    let f = '<p class="empty">Aucune zone active : crée tes écrans dans l\'onglet Mapping.</p>';
    if (z) {
      const s = scr(z), m = mapSize(z);
      const n = (k, label, v, step, title) => `<label title="${title || ''}"><span>${label}</span><input type="number" data-k="${k}" step="${step}" value="${round(v, 2)}"></label>`;
      f = `<h4>${esc(z.name)}</h4>
        <div class="quad4 s3-3">${n('x', 'Gauche ↔ droite (m)', s.x, 0.1, '0 = centre de la scène')}${n('y', 'Bas au sol (m)', s.y, 0.1, 'Hauteur du bas de l\'écran au-dessus du sol')}${n('z', 'Avant ↔ arrière (m)', s.z, 0.1, '+ = vers le public')}</div>
        <div class="row rotrow"><label>Angle <input type="number" data-k="rot" step="1" value="${round(s.rot, 1)}"> °</label>
          ${[-30, -15, 0, 15, 30].map(r => `<button class="btn sm${Math.round(s.rot) === r ? ' on' : ''}" data-rot="${r}">${r > 0 ? '+' : ''}${r}°</button>`).join('')}</div>
        <p class="note">Angle : + tourne l'écran vers la droite (un écran latéral gauche qui regarde le centre), − vers la gauche.</p>
        <div class="row rotrow"><label>Inclinaison <input type="number" data-k="tilt" step="1" value="${round(s.tilt, 1)}"> °</label>
          ${[0, 5, 10].map(r => `<button class="btn sm${Math.round(s.tilt) === r ? ' on' : ''}" data-tilt="${r}">${r}°</button>`).join('')}</div>
        <p class="note">Inclinaison : + penche le haut de l'écran vers le public (écran accroché haut qui regarde la salle).</p>
        <div class="quad4 two">${n('w', 'Largeur (m)', s.w, 0.01)}${n('h', 'Hauteur (m)', s.h, 0.01)}</div>
        <p class="note keep s3-size">${s.ownSize ? 'Taille choisie ici.' : `Taille du mapping : ${Math.round(z.src.w)} × ${Math.round(z.src.h)} px en P${m.pitch}.${z.pw > 0 && Math.abs(z.pw - m.w) > 0.02 ? ` Attention : tu avais saisi ${z.pw} m de large dans Mapping, mais la zone ne fait plus que ${round(m.w)} m.` : ''}`}${s.ownSize ? ' <button class="btn sm" data-act="size-reset">Reprendre la taille du mapping</button>' : ''}</p>
        <div class="row"><button class="btn sm" data-act="mirror" title="Place un écran symétrique (même hauteur, angle inverse) : pratique pour les latéraux">⇋ Symétrique de l'autre côté</button>
          <button class="btn sm" data-act="reset-one" title="Remet cet écran à sa place dans la composition">↺ Remettre</button></div>`;
    }
    side.innerHTML = `<div class="panel-h"><h3>Écrans</h3></div><ul class="zone-list s3-list">${list}</ul><div class="fields">${f}
      <p class="note">Chaque zone du Mapping est un écran. Sa taille vient du pitch LED (Mapping → « Taille exacte depuis le pitch LED »). La silhouette mesure 1,75 m. Cette vue n'envoie rien au mur : elle sert à voir le rendu réel.</p></div>`;
  }

  /* ---------- WebGL ---------- */
  function initGL() {
    const cv = $('#s3-canvas');
    gl = cv.getContext('webgl2', { antialias: true, depth: true, preserveDrawingBuffer: true, alpha: false });
    if (!cv.dataset.suivi) { cv.dataset.suivi = '1'; cv.addEventListener('webglcontextlost', e => e.preventDefault()); cv.addEventListener('webglcontextrestored', () => initGL()); }   // moteur graphique relancé
    if (!gl) { $('#s3-view').insertAdjacentHTML('beforeend', '<p class="empty">WebGL2 indisponible : la vue 3D ne peut pas s\'afficher.</p>'); return; }
    texs.clear();
    const p = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]]) {
      const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Scène 3D : ' + gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.bindAttribLocation(p, 0, 'a_pos'); gl.bindAttribLocation(p, 1, 'a_uv'); gl.linkProgram(p);
    prog = { p, mvp: gl.getUniformLocation(p, 'u_mvp'), tex: gl.getUniformLocation(p, 'u_tex'), useTex: gl.getUniformLocation(p, 'u_useTex'), col: gl.getUniformLocation(p, 'u_col'),
      mask: gl.getUniformLocation(p, 'u_mask'), maskTex: gl.getUniformLocation(p, 'u_maskTex') };
    masks.clear();
    const mk = (data, comps = 5) => {
      const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
      const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, comps * 4, 0);
      if (comps === 5) { gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12); }
      return { vao, n: data.length / comps };
    };
    const grid = [];
    for (let i = -20; i <= 20; i++) grid.push(i, 0, -20, i, 0, 20, -20, 0, i, 20, 0, i);
    bufs = {
      quad: mk([-0.5, -0.5, 0, 0, 0, 0.5, -0.5, 0, 1, 0, -0.5, 0.5, 0, 0, 1, 0.5, 0.5, 0, 1, 1]),
      seg: mk([-0.5, 0, 0, 0.5, 0, 0], 3),
      grid: mk(grid, 3),
      axis: mk([-20, 0.002, 0, 20, 0.002, 0], 3),
    };
  }
  function zoneTex(z, eng) {
    let t = texs.get(z.id);
    if (!t) {
      const alive = new Set(show().slices.map(s => s.id));                      // zones supprimées : leurs textures sont rendues à la carte graphique
      for (const [id, x] of texs) if (!alive.has(id)) { gl.deleteTexture(x); texs.delete(id); }
      for (const [id, x] of masks) if (!alive.has(id)) { gl.deleteTexture(x.tex); masks.delete(id); }
      t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
      texs.set(z.id, t);
    }
    if (eng && eng.cw) {                     // l'image de la zone, rendue par le moteur de la régie puis recopiée ici
      const k = Math.min(1, TEX_MAX / z.src.w, TEX_MAX / z.src.h), w = Math.max(2, Math.round(z.src.w * k)), h = Math.max(2, Math.round(z.src.h * k)), g = eng.canvas;
      if (g.width < w || g.height < h) { g.width = Math.max(g.width, w); g.height = Math.max(g.height, h); }
      eng.present('zone', w, h, { zone: z, fit: false });
      if (scratch.width !== w || scratch.height !== h) { scratch.width = w; scratch.height = h; }
      sctx.drawImage(g, 0, g.height - h, w, h, 0, 0, w, h);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, scratch);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    }
    return t;
  }

  /** Écran en forme (losange, cercle, triangle, hexagone, forme libre) : masque (texture) + contour, refaits si la forme change.
   *  Rectangle et carré : null (l'écran est le rectangle entier). */
  function shapeMask(z) {
    if (!z.shape || z.shape === 'rect' || z.shape === 'carre') return null;
    const groups = shapeGroups(z), sig = JSON.stringify(groups);
    let m = masks.get(z.id);
    if (m && m.sig === sig) return m;
    if (m) gl.deleteTexture(m.tex);
    const cv = document.createElement('canvas'); cv.width = cv.height = 256;
    const c = cv.getContext('2d'); c.fillStyle = '#fff';
    for (const g of groups) { c.beginPath(); g.forEach(([u, v], i) => (i ? c.lineTo(u * 256, v * 256) : c.moveTo(u * 256, v * 256))); c.closePath(); c.fill(); }
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    // point le plus bas de la forme (pour le pied)
    const all = groups.flat(), vmax = Math.max(...all.map(p => p[1])), low = all.filter(p => p[1] > vmax - 0.02);
    m = { sig, tex, footU: low.reduce((a, p) => a + p[0], 0) / low.length - 0.5, footV: 1 - vmax };
    masks.set(z.id, m);
    return m;
  }

  /* ---------- caméra ---------- */
  const eye = () => add(cam.target, mulS([Math.sin(cam.yaw) * Math.cos(cam.pitch), Math.sin(cam.pitch), Math.cos(cam.yaw) * Math.cos(cam.pitch)], cam.dist));
  function bounds() {
    const zs = zones(); if (!zs.length) return { c: [0, 2, 0], r: 4 };
    let lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (const z of zs) {
      const { s, ax, ay, c } = geo(z);
      for (const [u, v] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]) {
        const p = add(c, add(mulS(ax, u * s.w), mulS(ay, v * s.h)));
        lo = lo.map((x, i) => Math.min(x, p[i])); hi = hi.map((x, i) => Math.max(x, p[i]));
      }
    }
    lo[1] = 0;
    return { c: mulS(add(lo, hi), 0.5), r: Math.max(2, Math.hypot(...sub(hi, lo)) / 2) };
  }
  function fitCam(kind) {
    const b = bounds(), d = b.r / Math.tan(cam.fov / 2) * 1.15;
    cam.target = b.c.slice();
    Object.assign(cam, { public: { yaw: 0, pitch: 0.06, dist: d }, 34: { yaw: 0.65, pitch: 0.25, dist: d }, side: { yaw: Math.PI / 2 - 0.05, pitch: 0.12, dist: d }, top: { yaw: 0, pitch: 1.45, dist: d * 1.05 } }[kind] || {});
    camSet = true;
  }
  function matrices() {
    const cv = $('#s3-canvas'), asp = cv.width / Math.max(1, cv.height);
    const e = eye(), V = lookAt(e, cam.target, [0, 1, 0]), P = perspective(cam.fov, asp, 0.05, 400);
    return { e, VP: mul4(P, V), asp };
  }
  /** Rayon (origine, direction) sous le pointeur. */
  function ray(ev) {
    const cv = $('#s3-canvas'), r = cv.getBoundingClientRect(), { e, asp } = matrices();
    const nx = ((ev.clientX - r.left) / r.width) * 2 - 1, ny = 1 - ((ev.clientY - r.top) / r.height) * 2, t = Math.tan(cam.fov / 2);
    const f = norm(sub(cam.target, e)), right = norm(cross(f, [0, 1, 0])), up = cross(right, f);
    return { o: e, d: norm(add(f, add(mulS(right, nx * t * asp), mulS(up, ny * t)))) };
  }
  function pick(ev) {
    const { o, d } = ray(ev); let best = null;
    for (const z of zones()) {
      const { s, ax, ay, an, c } = geo(z), den = dot(d, an);
      if (Math.abs(den) < 1e-6) continue;
      const t = dot(sub(c, o), an) / den; if (t <= 0) continue;
      const p = add(o, mulS(d, t)), q = sub(p, c);
      if (Math.abs(dot(q, ax)) <= s.w / 2 && Math.abs(dot(q, ay)) <= s.h / 2 && (!best || t < best.t)) best = { z, t, p };
    }
    return best;
  }
  const planeHit = (o, d, p0, n) => { const den = dot(d, n); if (Math.abs(den) < 1e-6) return null; const t = dot(sub(p0, o), n) / den; return t > 0 ? add(o, mulS(d, t)) : null; };

  /* ---------- dessin ---------- */
  function frame(eng) {
    lastEng = eng;
    if (!gl || !$('#s3-canvas')) return;
    const cv = $('#s3-canvas'), dpr = Math.min(2, devicePixelRatio || 1), r = cv.getBoundingClientRect();
    const W = Math.max(2, Math.round(r.width * dpr)), H = Math.max(2, Math.round(r.height * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const { VP } = matrices();
    gl.viewport(0, 0, W, H); gl.clearColor(0.02, 0.022, 0.03, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.useProgram(prog.p); gl.uniform1i(prog.tex, 0); gl.uniform1i(prog.maskTex, 1); gl.activeTexture(gl.TEXTURE0);
    const draw = (buf, M, mode, col, tex, mask) => {
      gl.uniformMatrix4fv(prog.mvp, false, M ? mul4(VP, M) : VP);
      gl.uniform1i(prog.mask, mask ? 1 : 0);
      if (mask) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, mask.tex); gl.activeTexture(gl.TEXTURE0); }
      gl.uniform1i(prog.useTex, tex ? 1 : 0); if (tex) gl.bindTexture(gl.TEXTURE_2D, tex); else gl.uniform4fv(prog.col, col);
      gl.bindVertexArray(buf.vao); gl.drawArrays(mode, 0, buf.n);
    };
    // sol + quadrillage 1 m + ligne du nez de scène (z = 0)
    draw(bufs.quad, model([0, -0.003, 0], [1, 0, 0], [0, 0, -1], [0, 1, 0], 40, 40), gl.TRIANGLE_STRIP, [0.045, 0.048, 0.06, 1]);
    draw(bufs.grid, null, gl.LINES, [0.13, 0.14, 0.17, 1]);
    draw(bufs.axis, null, gl.LINES, [0.42, 0.33, 0.12, 1]);
    // silhouette 1,75 m à gauche des écrans, pour l'échelle
    const b = bounds(), sx = b.c[0] - b.r - 0.6;
    draw(bufs.quad, model([sx, 0.7, 0.6], [1, 0, 0], [0, 1, 0], [0, 0, 1], 0.42, 1.4), gl.TRIANGLE_STRIP, [0.3, 0.32, 0.38, 1]);
    draw(bufs.quad, model([sx, 1.6, 0.6], [1, 0, 0], [0, 1, 0], [0, 0, 1], 0.24, 0.28), gl.TRIANGLE_STRIP, [0.3, 0.32, 0.38, 1]);
    // écrans : cadre sombre derrière, image devant, contour doré si sélectionné ; un écran en forme n'a ni cadre carré ni fond hors forme
    // Deux écrans qui se chevauchent dans le même plan (zones qui se chevauchent dans la composition) se disputaient chaque pixel :
    // des carreaux clignotaient à la jonction. Chaque écran est donc décalé de 4 mm vers l'avant de plus que le précédent :
    // invisible à l'œil, mais l'ordre est net (le dernier de la liste passe devant).
    zones().forEach((z, i) => {
      const g = geo(z), { s, ax, ay, an } = g, m = shapeMask(z), c = add(g.c, mulS(an, i * 0.004));
      if (m) draw(bufs.quad, model(add(c, mulS(an, -0.025)), ax, ay, an, s.w, s.h), gl.TRIANGLE_STRIP, [0.08, 0.085, 0.1, 1], null, m);
      else draw(bufs.quad, model(add(c, mulS(an, -0.025)), ax, ay, an, s.w + 0.06, s.h + 0.06), gl.TRIANGLE_STRIP, [0.08, 0.085, 0.1, 1]);
      draw(bufs.quad, model(c, ax, ay, an, s.w, s.h), gl.TRIANGLE_STRIP, null, zoneTex(z, eng), m);
      // écran sélectionné : 4 équerres dorées aux coins, à 10 cm du bord. Pas un contour complet, pour qu'on ne le confonde pas
      // avec l'effet « Cadres des écrans » ; jamais dans l'image enregistrée (« ⤓ Image »), et rien de tout ça ne part vers le mur.
      if (z.id === selId && !shooting) {
        gl.disable(gl.DEPTH_TEST);
        const hw = s.w / 2 + 0.1, hh = s.h / 2 + 0.1, L = Math.min(0.4, Math.max(0.12, Math.min(s.w, s.h) * 0.15)), gold = [0.94, 0.71, 0.16, 1];
        const base = add(c, mulS(an, 0.01));
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          const k = add(base, add(mulS(ax, sx * hw), mulS(ay, sy * hh)));
          draw(bufs.seg, model(add(k, mulS(ax, -sx * L / 2)), ax, ay, an, L, 1), gl.LINES, gold);
          draw(bufs.seg, model(add(k, mulS(ay, -sy * L / 2)), ay, ax, an, L, 1), gl.LINES, gold);
        }
        gl.enable(gl.DEPTH_TEST);
      }
      // pied de l'écran (structure) quand il ne touche pas le sol : deux pieds sous un rectangle, un seul sous la pointe d'une forme
      const bottom = s.y + (m ? m.footV * s.h : 0);
      if (bottom > 0.05) for (const u of m ? [m.footU] : [-0.42, 0.42]) {
        const foot = add([s.x, 0, s.z], mulS(ax, u * s.w));
        draw(bufs.quad, model(add(foot, [0, bottom / 2, 0]), ax, [0, 1, 0], an, 0.06, bottom), gl.TRIANGLE_STRIP, [0.16, 0.17, 0.2, 1]);
      }
    });
    labels(VP);
  }
  function labels(VP) {
    const box = $('#s3-labels'); if (!box) return;
    const r = $('#s3-canvas').getBoundingClientRect(), out = [];
    for (const z of zones()) {
      const { s, ay, c } = geo(z), p = add(c, mulS(ay, s.h / 2 + 0.25));
      const x = VP[0] * p[0] + VP[4] * p[1] + VP[8] * p[2] + VP[12], y = VP[1] * p[0] + VP[5] * p[1] + VP[9] * p[2] + VP[13], w = VP[3] * p[0] + VP[7] * p[1] + VP[11] * p[2] + VP[15];
      if (w <= 0) continue;
      out.push(`<span class="${z.id === selId ? 'sel' : ''}" style="left:${((x / w + 1) / 2 * r.width).toFixed(0)}px;top:${((1 - y / w) / 2 * r.height).toFixed(0)}px">${esc(z.name)} · ${round(s.w, 1)} × ${round(s.h, 1)} m</span>`);
    }
    const html = out.join(''); if (box.innerHTML !== html) box.innerHTML = html;
  }

  /* ---------- actions ---------- */
  function select(id) { selId = id; renderSide(); }
  function save() { ctx.commit(); }
  /** Écarte les écrans d'une même rangée (ceux qui se chevauchent en hauteur : latéraux + central), 1 m entre chacun, ordre
   *  gauche → droite gardé, rangée centrée au même endroit. Un écran seul à sa hauteur (bande dessous, bandeau au-dessus) ne bouge pas. */
  function spread() {
    const all = zones().map(z => ({ z, s: scr(z) }));
    const rows = [];
    for (const it of all.sort((a, b) => a.s.y - b.s.y)) {
      const lo = it.s.y, hi = it.s.y + it.s.h;
      const row = rows.find(r => lo < r.hi - 0.05 && hi > r.lo + 0.05);
      if (row) { row.items.push(it); row.lo = Math.min(row.lo, lo); row.hi = Math.max(row.hi, hi); } else rows.push({ lo, hi, items: [it] });
    }
    const multi = rows.filter(r => r.items.length > 1);
    if (!multi.length) { ctx.toast('Aucun écran à écarter : ils sont déjà séparés (ou seuls à leur hauteur).'); return; }
    const gap = 1;
    for (const r of multi) {
      const its = r.items.sort((a, b) => a.s.x - b.s.x);
      const mid = (Math.min(...its.map(i => i.s.x - i.s.w / 2)) + Math.max(...its.map(i => i.s.x + i.s.w / 2))) / 2;
      let x = mid - (its.reduce((a, i) => a + i.s.w, 0) + gap * (its.length - 1)) / 2;
      for (const { z, s } of its) { setScr(z, { x: round(x + s.w / 2) }); x += s.w + gap; }
    }
    save(); renderSide(); fitCam('public');
  }
  function bind() {
    root.addEventListener('click', e => {
      const t = e.target;
      const li = t.closest('.s3-list li'); if (li) { select(li.dataset.id); return; }
      const cb = t.closest('[data-cam]'); if (cb) { fitCam(cb.dataset.cam); return; }
      const z = zones().find(x => x.id === selId);
      if (t.closest('[data-rot]') && z) { setScr(z, { rot: +t.closest('[data-rot]').dataset.rot }); save(); renderSide(); return; }
      if (t.closest('[data-tilt]') && z) { setScr(z, { tilt: +t.closest('[data-tilt]').dataset.tilt }); save(); renderSide(); return; }
      const act = t.closest('[data-act]')?.dataset.act; if (!act) return;
      if (act === 'spread') spread();
      else if (act === 'compo') { st3().screens = {}; save(); renderSide(); fitCam('public'); }
      else if (act === 'shot') snapshot();
      else if (!z) return;
      else if (act === 'reset-one') { delete st3().screens[z.id]; save(); renderSide(); }
      else if (act === 'size-reset') { const e2 = st3().screens[z.id]; if (e2) { delete e2.w; delete e2.h; } save(); renderSide(); }
      else if (act === 'mirror') {
        const s = scr(z); if (Math.abs(s.x) < s.w / 2) { ctx.toast(`« ${z.name} » est au centre : son symétrique serait au même endroit. Choisis un écran de côté.`); return; }
        const other = zones().filter(x => x.id !== z.id).sort((a, b) => Math.abs(scr(a).x + s.x) - Math.abs(scr(b).x + s.x))[0];
        if (!other) { ctx.toast('Il faut une autre zone pour la placer en symétrique.'); return; }
        setScr(other, { x: -s.x, y: s.y, z: s.z, rot: -s.rot, tilt: s.tilt }); save(); renderSide();
        ctx.toast(`« ${other.name} » placé en symétrique de « ${z.name} ».`);
      }
    });
    root.addEventListener('change', e => {
      const k = e.target.dataset?.k, z = zones().find(x => x.id === selId); if (!k || !z) return;
      let v = +e.target.value; if (!Number.isFinite(v)) return;
      if (k === 'w' || k === 'h') {                              // la taille garde les proportions de la zone
        if (v <= 0.01) return;
        const s = scr(z), ar = s.w / s.h;
        setScr(z, k === 'w' ? { w: v, h: round(v / ar, 3) } : { h: v, w: round(v * ar, 3) });
      } else {
        if (k === 'y') v = Math.max(0, v);
        if (k === 'rot') v = ((v + 180) % 360 + 360) % 360 - 180;
        if (k === 'tilt') v = Math.max(-80, Math.min(80, v));
        setScr(z, { [k]: v });
      }
      save(); renderSide();
    });
    const cv = $('#s3-canvas');
    cv.addEventListener('contextmenu', e => e.preventDefault());
    cv.addEventListener('pointerdown', e => {
      cv.setPointerCapture(e.pointerId);
      const hit = e.button === 0 && !e.altKey ? pick(e) : null;
      if (hit) {
        if (selId !== hit.z.id) select(hit.z.id);
        const s = scr(hit.z);
        drag = { kind: e.shiftKey ? 'lift' : 'move', z: hit.z, p0: hit.p, s0: s, moved: false };
      } else drag = { kind: e.button === 2 || e.altKey ? 'pan' : 'orbit', x: e.clientX, y: e.clientY };
    });
    cv.addEventListener('pointermove', e => {
      if (!drag) return;
      if (drag.kind === 'orbit') {
        cam.yaw -= (e.clientX - drag.x) * 0.006; cam.pitch = Math.max(-0.05, Math.min(1.5, cam.pitch + (e.clientY - drag.y) * 0.005));
        drag.x = e.clientX; drag.y = e.clientY;
      } else if (drag.kind === 'pan') {
        const e0 = eye(), f = norm(sub(cam.target, e0)), right = norm(cross(f, [0, 1, 0])), up = cross(right, f), k = cam.dist * 0.0016;
        cam.target = add(cam.target, add(mulS(right, -(e.clientX - drag.x) * k), mulS(up, (e.clientY - drag.y) * k)));
        drag.x = e.clientX; drag.y = e.clientY;
      } else {
        const { o, d } = ray(e), s0 = drag.s0;
        if (drag.kind === 'move') {                            // au sol : plan horizontal à la hauteur du point saisi
          const p = planeHit(o, d, drag.p0, [0, 1, 0]); if (!p) return;
          setScr(drag.z, { x: round(s0.x + p[0] - drag.p0[0]), z: round(s0.z + p[2] - drag.p0[2]) });
        } else {                                               // en hauteur : plan vertical face à la caméra
          const f = sub(drag.p0, o), n = norm([f[0], 0, f[2]]), p = planeHit(o, d, drag.p0, n); if (!p) return;
          setScr(drag.z, { y: Math.max(0, round(s0.y + p[1] - drag.p0[1])) });
        }
        drag.moved = true;
      }
    });
    const end = () => { if (drag?.moved) { save(); renderSide(); } drag = null; };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    cv.addEventListener('wheel', e => { e.preventDefault(); cam.dist = Math.max(1, Math.min(150, cam.dist * Math.exp(e.deltaY * 0.0012))); }, { passive: false });
  }
  function snapshot() {
    const cv = $('#s3-canvas'); if (!cv) return;
    shooting = true; frame(lastEng); shooting = false;   // l'image part sans le repère de sélection (toBlob lit le canevas tout de suite)
    cv.toBlob(b => {
      if (!b) { ctx.toast('Image impossible à créer.', 'err'); return; }
      const a = document.createElement('a'); a.href = URL.createObjectURL(b);
      a.download = `${(show().name || 'show').replace(/[\\/:*?"<>|]+/g, '-')} - vue 3D.png`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }, 'image/png');
  }

  return {
    render,
    frame,
    /** Le show a été remplacé (ouverture, nouveau show) : on oublie les textures et la caméra. */
    reset() { for (const t of texs.values()) gl?.deleteTexture(t); texs.clear(); for (const m of masks.values()) gl?.deleteTexture(m.tex); masks.clear(); camSet = false; selId = null; if (built && $('#s3-view')) fitCam('public'); },
  };
}
