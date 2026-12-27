/* Régie LED — moteur de rendu WebGL2, identique dans la régie (aperçu) et dans la fenêtre de sortie.
 *
 * À chaque image :
 *   1. chaque calque est dessiné dans un tampon (clip sortant + clip entrant = fondu enchaîné, effets du calque) ;
 *   2. les calques sont empilés dans la « composition » selon leur mode de mélange et leur opacité ;
 *   3. present('comp')   affiche la composition telle quelle (aperçu) ;
 *      present('output') découpe la composition en zones et pose chaque zone sur la sortie HDMI (mapping).
 */
import { MIRROR_FRESH } from './mirror.js';
import { isCovered, opaqueFile, paintedBox } from './cover.js';
import { transitionCode, hexToRgb, sliceMatrix, SHAPE_INDEX, shapePoints, shapeGroups, validPoly, fullQuad, zoneQuad, zonePoint, squareToQuad, newClip, isTimerClip, RETOUR_TIMER, isDark } from './model.js';
import { createSource, sourceSig } from './sources.js';
import { Reprise, toClose } from './reprise.js';
import { Ouvertures, LEAD_MS } from './ouvertures.js';

const VERT = `#version 300 es
in vec2 a_pos; out vec2 v_uv;
void main(){ v_uv = a_pos*0.5+0.5; gl_Position = vec4(a_pos,0.,1.); }`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_uv; out vec4 o;
uniform sampler2D u_tex;
uniform vec2 u_size, u_off;
uniform vec4 u_rect;
uniform vec4 u_crop;
uniform vec2 u_res;
uniform float u_rrot;
uniform int u_zshape;
uniform int u_zq; uniform vec3 u_zh0, u_zh1, u_zh2;   // zone à coins libres : composition (y vers le bas) → carré de la zone
uniform sampler2D u_mask;                           // forme libre (u_zshape == 6) : masque dessiné à la main
uniform float u_rot, u_aspect, u_alpha, u_beat, u_audio;
uniform float u_bri, u_con, u_sat, u_hue, u_inv, u_pix, u_rgb, u_strobe, u_pulse, u_zoom, u_audioAmt, u_tintAmt;
uniform int u_mirror, u_premul;                    // u_premul : couleurs déjà multipliées par leur transparence (diaporama)
uniform vec3 u_tint;
uniform int u_tr; uniform float u_trT, u_trIn;      // transition en cours : type (1 volet →, 2 volet ↓, 3 glisser, 4 iris, 5 zoom), avancement 0..1, 1 = image entrante
vec3 hueRot(vec3 c, float a){ const vec3 k = vec3(0.57735); float ca = cos(a), sa = sin(a); return c*ca + cross(k,c)*sa + k*dot(k,c)*(1.-ca); }
vec4 samp(vec2 uv){
  vec2 p = uv - 0.5 - u_off;
  p.x *= u_aspect; float c = cos(u_rot), s = sin(u_rot); p = vec2(c*p.x + s*p.y, -s*p.x + c*p.y); p.x /= u_aspect;
  vec2 t = p/u_size + 0.5;
  if (t.x < 0. || t.x > 1. || t.y < 0. || t.y > 1.) return vec4(0.);
  vec4 col = texture(u_tex, mix(u_crop.xy, u_crop.zw, t));     // rognage du clip (0,0,1,1 = image entière)
  return vec4(u_premul == 1 ? col.rgb : col.rgb*col.a, col.a);
}
void main(){
  vec2 uv;
  if (u_zq == 1) {                                    // zone à coins libres : homographie inverse vers le carré de la zone
    vec3 hp = vec3(v_uv.x, 1. - v_uv.y, 1.), hq = vec3(dot(u_zh0, hp), dot(u_zh1, hp), dot(u_zh2, hp));
    if (hq.z <= 1e-7) { o = vec4(0.); return; }
    uv = vec2(hq.x/hq.z, 1. - hq.y/hq.z);
  }
  else if (u_rrot != 0.) {                            // zone tournée (écran en losange) : repère local de la zone
    vec2 ps = (v_uv - (u_rect.xy + u_rect.zw*0.5))*u_res; ps.y = -ps.y;
    float cr = cos(u_rrot), sr = sin(u_rrot);
    vec2 l = vec2(cr*ps.x + sr*ps.y, -sr*ps.x + cr*ps.y);
    uv = vec2(l.x/(u_rect.z*u_res.x) + 0.5, 0.5 - l.y/(u_rect.w*u_res.y));
  } else uv = (v_uv - u_rect.xy)/u_rect.zw;          // zone cible du calque (toute l'image : 0,0,1,1)
  if (uv.x < 0. || uv.x > 1. || uv.y < 0. || uv.y > 1.) { o = vec4(0.); return; }
  if (u_zshape > 0) {                                 // forme de l'écran : le calque est découpé à cette forme
    vec2 zm = abs(uv - 0.5); float vd = 1. - uv.y;
    if ((u_zshape == 1 && zm.x + zm.y > 0.5) || (u_zshape == 2 && dot(zm*2., zm*2.) > 1.) || (u_zshape == 3 && zm.x > vd*0.5)
      || (u_zshape == 4 && zm.x > (1. - vd)*0.5) || (u_zshape == 5 && zm.y > 0.5 - 0.5*zm.x)) { o = vec4(0.); return; }
    if (u_zshape == 6 && texture(u_mask, uv).r < 0.5) { o = vec4(0.); return; }
  }
  if (u_tr > 0) {                                     // transitions dans le repère de la zone (uv 0..1, y vers le haut)
    float e = u_trT*u_trT*(3. - 2.*u_trT);           // départ et arrivée en douceur
    if (u_tr == 1) { if ((u_trIn > 0.5) != (uv.x < e)) { o = vec4(0.); return; } }
    else if (u_tr == 2) { if ((u_trIn > 0.5) != (uv.y > 1. - e)) { o = vec4(0.); return; } }
    else if (u_tr == 3) { uv.x += u_trIn > 0.5 ? e - 1. : e; if (uv.x < 0. || uv.x > 1.) { o = vec4(0.); return; } }
    else if (u_tr == 4) {
      vec2 d = (uv - 0.5)*vec2(u_aspect, 1.); float R = e*0.5*length(vec2(u_aspect, 1.)) * 1.02;
      if ((u_trIn > 0.5) != (length(d) < R)) { o = vec4(0.); return; }
    }
    else if (u_tr == 5) { float k = u_trIn > 0.5 ? mix(0.55, 1., e) : mix(1., 1.6, e); uv = (uv - 0.5)/k + 0.5; if (uv.x < 0. || uv.x > 1. || uv.y < 0. || uv.y > 1.) { o = vec4(0.); return; } }
  }
  float bp = fract(u_beat);
  uv = (uv - 0.5)/(1. + u_zoom*0.3*pow(1.-bp, 3.)) + 0.5;
  if (u_mirror == 1 || u_mirror == 3) uv.x = 0.5 - abs(uv.x - 0.5);
  if (u_mirror == 2 || u_mirror == 3) uv.y = 0.5 + abs(uv.y - 0.5);
  if (u_mirror == 4) {
    vec2 p = uv - 0.5; p.x *= u_aspect;
    float seg = 6.2831853/8., a = mod(atan(p.y, p.x), seg); a = abs(a - seg*0.5);
    p = length(p)*vec2(cos(a), sin(a)); p.x /= u_aspect; uv = p + 0.5;
  }
  if (u_pix > 0.) { float n = mix(160., 6., u_pix); vec2 g = vec2(n*u_aspect, n); uv = (floor(uv*g) + 0.5)/g; }
  vec4 c;
  if (u_rgb > 0.) {
    float d = u_rgb*0.04; vec4 a = samp(uv + vec2(d,0.)), b = samp(uv), e = samp(uv - vec2(d,0.));
    c = vec4(a.r, b.g, e.b, max(max(a.a, b.a), e.a));
  } else c = samp(uv);
  vec3 rgb = c.a > 0. ? c.rgb/c.a : vec3(0.);
  if (u_hue != 0.) rgb = hueRot(rgb, u_hue*6.2831853);
  float l = dot(rgb, vec3(.2126,.7152,.0722));
  rgb = mix(vec3(l), rgb, u_sat);
  rgb = (rgb - 0.5)*u_con + 0.5;
  rgb = mix(rgb, 1. - rgb, u_inv);
  rgb = mix(rgb, l*u_tint*1.4, u_tintAmt);
  float gain = u_bri;
  gain *= mix(1., 0.15 + 1.7*u_audio, u_audioAmt);
  gain *= mix(1., 0.25 + 1.25*pow(1.-bp, 2.), u_pulse);
  rgb = clamp(rgb*gain, 0., 1.);
  float al = c.a*u_alpha;
  if (u_strobe > 0.) al *= step(fract(u_beat*u_strobe), 0.5);
  o = vec4(rgb*al, al);
}`;

/* Clip tout simple (ni effet, ni transition, ni rotation, ni forme) : même image que FRAG_SRC, sans ses calculs. Sur un PC sans vraie carte
 * graphique, un compte à rebours ou une vidéo plein écran dans quatre sorties figeait tout, régie comprise. Voir simple(). */
const FRAG_PLAIN = `#version 300 es
precision highp float;
in vec2 v_uv; out vec4 o;
uniform sampler2D u_tex; uniform vec2 u_size, u_off; uniform vec4 u_rect, u_crop; uniform float u_alpha; uniform int u_premul;
void main(){
  vec2 uv = (v_uv - u_rect.xy)/u_rect.zw, t = (uv - 0.5 - u_off)/u_size + 0.5;
  if (uv.x < 0. || uv.x > 1. || uv.y < 0. || uv.y > 1. || t.x < 0. || t.x > 1. || t.y < 0. || t.y > 1.) { o = vec4(0.); return; }
  vec4 c = texture(u_tex, mix(u_crop.xy, u_crop.zw, t)); float al = c.a*u_alpha;
  o = vec4(c.rgb*(u_premul == 1 ? u_alpha : al), al);
}`;

const FRAG_BLIT = `#version 300 es
precision highp float;
in vec2 v_uv; out vec4 o;
uniform sampler2D u_tex; uniform float u_mul, u_alpha;
void main(){ vec4 c = texture(u_tex, v_uv); o = vec4(c.rgb*u_mul, c.a)*u_alpha; }`;

const FRAG_MAP = `#version 300 es
precision highp float;
in vec2 v_uv; out vec4 o;
uniform sampler2D u_tex, u_mask; uniform vec3 u_h0, u_h1, u_h2; uniform vec4 u_src; uniform vec2 u_res; uniform float u_mul, u_rot; uniform int u_shape;
uniform int u_sq; uniform vec3 u_sh0, u_sh1, u_sh2;          // zone à coins libres : carré de la zone → composition
void main(){
  vec3 p = vec3(v_uv.x, 1. - v_uv.y, 1.);
  vec3 q = vec3(dot(u_h0,p), dot(u_h1,p), dot(u_h2,p));
  if (q.z <= 1e-7) discard;
  vec2 uv = q.xy/q.z;
  if (uv.x < 0. || uv.x > 1. || uv.y < 0. || uv.y > 1.) discard;
  vec2 m = abs(uv - 0.5);                                   // forme de l'écran
  if (u_shape == 1 && m.x + m.y > 0.5) discard;
  if (u_shape == 2 && dot(m*2., m*2.) > 1.) discard;
  if (u_shape == 3 && m.x > uv.y*0.5) discard;
  if (u_shape == 4 && m.x > (1. - uv.y)*0.5) discard;
  if (u_shape == 5 && m.y > 0.5 - 0.5*m.x) discard;
  if (u_shape == 6 && texture(u_mask, vec2(uv.x, 1. - uv.y)).r < 0.5) discard;   // forme libre : masque (v vers le haut)
  vec2 c = u_src.xy + uv*u_src.zw;
  if (u_sq == 1) { vec3 sp = vec3(uv, 1.), sr = vec3(dot(u_sh0, sp), dot(u_sh1, sp), dot(u_sh2, sp)); c = sr.xy/sr.z; }
  else if (u_rot != 0.) {
    vec2 d = (uv - 0.5)*u_src.zw*u_res; float cr = cos(u_rot), sr = sin(u_rot);
    c = (u_src.xy + u_src.zw*0.5) + vec2(cr*d.x - sr*d.y, sr*d.x + cr*d.y)/u_res;
    if (c.x < 0. || c.x > 1. || c.y < 0. || c.y > 1.) discard;
  }
  o = vec4(texture(u_tex, vec2(c.x, 1. - c.y)).rgb*u_mul, 1.);
}`;

const FRAG_GEN = `#version 300 es
precision highp float;
in vec2 v_uv; out vec4 o;
uniform int u_kind; uniform float u_t, u_beat, u_scale, u_aspect, u_transp; uniform vec3 u_a, u_b;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
void main(){
  vec2 uv = v_uv; vec2 p = (uv - 0.5)*vec2(u_aspect, 1.); float m = 1.;
  if (u_kind == 1) m = 0.5 + 0.5*sin(6.2831853*(uv.x*u_scale*0.5 + uv.y*0.25 - u_t*0.15));
  else if (u_kind == 2) m = smoothstep(0.48, 0.52, abs(fract(p.x*u_scale*3. - u_t*0.5) - 0.5)*2.);
  else if (u_kind == 3) m = smoothstep(0.48, 0.52, abs(fract(p.y*u_scale*3. - u_t*0.5) - 0.5)*2.);
  else if (u_kind == 4) {
    float s = u_scale*3., t = u_t;
    float v = sin(p.x*s + t) + sin(p.y*s*1.3 + t*1.3) + sin((p.x + p.y)*s*0.8 + t*0.7) + sin(length(p)*s*2. - t*1.5);
    m = 0.5 + 0.5*sin(v*1.6);
  }
  else if (u_kind == 5) m = smoothstep(0.45, 0.55, abs(fract(length(p)*u_scale*3. - u_t*0.5) - 0.5)*2.);
  else if (u_kind == 6) { vec2 g = floor(p*u_scale*4. + vec2(u_t*0.5, 0.)); m = mod(g.x + g.y, 2.); }
  else if (u_kind == 7) m = hash(floor(uv*vec2(u_aspect,1.)*90.*u_scale) + floor(u_t*24.)*7.13);
  else if (u_kind == 8) m = pow(1. - fract(u_beat), 4.);
  else if (u_kind == 9) { float x = fract(u_t*0.25)*1.3 - 0.15; m = smoothstep(0.12/u_scale, 0., abs(uv.x - x)); }
  float a = u_transp > 0.5 ? m : 1.;
  vec3 col = u_transp > 0.5 ? u_a : mix(u_b, u_a, m);
  o = vec4(col, a);
}`;

/* Effet « Cadres des écrans » : un contour lumineux autour de chaque zone, dessiné sur toute la composition (fond transparent,
 * posé par-dessus les autres calques). Zones droites : rectangle à coins arrondis ; formes (losange, cercle…) et coins libres :
 * polygone. Distances en pixels de la composition, donc épaisseur identique sur toutes les zones. */
export const FRAME_MAX_Z = 16, FRAME_MAX_PTS = 256;
const FRAG_FRAMES = `#version 300 es
precision highp float;
in vec2 v_uv; out vec4 o;
uniform vec2 u_res; uniform int u_n, u_anim; uniform float u_t, u_beat, u_count, u_thick, u_glow, u_glowAmt, u_round, u_inset, u_clip; uniform vec3 u_a, u_b;
uniform int u_zt[${16}], u_zs[${16}], u_zc[${16}]; uniform vec2 u_zctr[${16}], u_zhalf[${16}]; uniform float u_zrot[${16}];
uniform vec2 u_pts[${256}];
float sdBox(vec2 q, vec2 h, float r){ r = min(r, min(h.x, h.y)); vec2 d = abs(q) - h + r; return length(max(d, 0.)) + min(max(d.x, d.y), 0.) - r; }
float sdPoly(vec2 p, int s, int n){
  vec2 v0 = u_pts[s]; float d = dot(p - v0, p - v0), sg = 1.;
  for (int i = 0, j = n - 1; i < n; j = i, i++) {
    vec2 vi = u_pts[s + i], vj = u_pts[s + j], e = vj - vi, w = p - vi, b = w - e*clamp(dot(w, e)/dot(e, e), 0., 1.);
    d = min(d, dot(b, b));
    bvec3 c = bvec3(p.y >= vi.y, p.y < vj.y, e.x*w.y > e.y*w.x);
    if (all(c) || all(not(c))) sg = -sg;
  }
  return sg*sqrt(d);
}
vec3 hsv(float h){ return clamp(abs(mod(h*6. + vec3(0., 4., 2.), 6.) - 3.) - 1., 0., 1.); }
void main(){
  vec2 p = vec2(v_uv.x, 1. - v_uv.y)*u_res;           // pixels de la composition, y vers le bas
  vec3 col = vec3(0.); float al = 0., mk = 0.;
  for (int k = 0; k < u_n; k++) {
    vec2 q = p - u_zctr[k]; float cr = cos(-u_zrot[k]), sr = sin(-u_zrot[k]);
    vec2 lq = vec2(cr*q.x - sr*q.y, sr*q.x + cr*q.y);
    float d = u_zt[k] == 0 ? sdBox(lq, u_zhalf[k], u_round) : sdPoly(p, u_zs[k], u_zc[k]);
    if (u_clip > 0.5) {                                    // « masquer ce qui dépasse » : noir dans l'écran, au-delà du bord extérieur du cadre
      float ds = u_zt[k] == 0 ? sdBox(lq, u_zhalf[k], 0.) : d;
      mk = max(mk, (1. - smoothstep(-0.75, 0.75, ds))*smoothstep(-0.75, 0.75, d + u_inset));
    }
    float dd = abs(d + u_inset + u_thick*0.5), hw = u_thick*0.5;
    float line = 1. - smoothstep(hw - 0.75, hw + 0.75, dd);
    float glow = u_glowAmt*exp(-max(dd - hw, 0.)/max(u_glow, 0.5));
    float a = clamp(line + glow, 0., 1.);
    if (a < 0.002) continue;
    float s = atan(lq.y, lq.x)/6.2831853 + 0.5;           // position le long du contour (0..1, sens horaire)
    float I = 1.; vec3 c = u_a;
    if (u_anim == 1) I = 0.25 + 0.75*(0.5 + 0.5*sin(u_t*3.1415927));
    else if (u_anim == 2) { float f = fract(s*u_count - u_t*0.5); I = 0.1 + pow(f, 5.); c = mix(u_b, u_a, f); }
    else if (u_anim == 3) c = hsv(fract(s + u_t*0.2));
    else if (u_anim == 4) I = 0.12 + 0.88*smoothstep(0.42, 0.58, abs(fract(s*24.*u_count - u_t) - 0.5)*2.);
    else if (u_anim == 5) I = 0.15 + 0.85*pow(1. - fract(u_beat), 3.);
    else if (u_anim == 6) c = mix(u_a, u_b, 0.5 + 0.5*sin((s - u_t*0.25)*6.2831853));
    a *= I;
    if (a > al) { al = a; col = c; }
  }
  float A = al + mk*(1. - al);                           // le cadre passe devant le masque noir
  o = A > 0.0001 ? vec4(col*al/A, A) : vec4(0.);
}`;

/* « Effets lumière » (js/lightfx.js calcule tout) : chaque écran reçoit une intensité, une couleur et une phase, et le shader
 * ne fait que peindre la zone. Rendu : 0 = sur l'image (noir qui laisse passer l'image selon l'intensité), 1 = couleur
 * par-dessus, 2 = couleur sur fond noir. Hors des écrans concernés : transparent. */
const FRAG_LIGHT = `#version 300 es
precision highp float;
in vec2 v_uv; out vec4 o;
uniform vec2 u_res; uniform int u_n, u_mode, u_sk, u_dir; uniform float u_w, u_cnt;
uniform int u_zt[${16}], u_zs[${16}], u_zc[${16}]; uniform vec2 u_zctr[${16}], u_zhalf[${16}]; uniform float u_zrot[${16}];
uniform float u_zI[${16}], u_zph[${16}], u_zround[${16}], u_zinset[${16}]; uniform vec3 u_zcol[${16}];   // round/inset : cadre actif sur l'écran (px)
uniform vec2 u_pts[${256}];
float sdBox(vec2 q, vec2 h, float r){ r = min(r, min(h.x, h.y)); vec2 d = abs(q) - h + r; return length(max(d, 0.)) + min(max(d.x, d.y), 0.) - r; }
float sdPoly(vec2 p, int s, int n){
  vec2 v0 = u_pts[s]; float d = dot(p - v0, p - v0), sg = 1.;
  for (int i = 0, j = n - 1; i < n; j = i, i++) {
    vec2 vi = u_pts[s + i], vj = u_pts[s + j], e = vj - vi, w = p - vi, b = w - e*clamp(dot(w, e)/dot(e, e), 0., 1.);
    d = min(d, dot(b, b));
    bvec3 c = bvec3(p.y >= vi.y, p.y < vj.y, e.x*w.y > e.y*w.x);
    if (all(c) || all(not(c))) sg = -sg;
  }
  return sg*sqrt(d);
}
void main(){
  vec2 p = vec2(v_uv.x, 1. - v_uv.y)*u_res;           // pixels de la composition, y vers le bas
  int hit = -1; vec2 uv = vec2(0.);
  for (int k = 0; k < u_n; k++) {                      // le dernier écran de la liste passe devant (comme le mapping)
    vec2 q = p - u_zctr[k]; float cr = cos(-u_zrot[k]), sr = sin(-u_zrot[k]);
    vec2 lq = vec2(cr*q.x - sr*q.y, sr*q.x + cr*q.y);
    float sd = u_zt[k] == 0 ? sdBox(lq, u_zhalf[k], u_zround[k]) : sdPoly(p, u_zs[k], u_zc[k]);
    bool inside = sd + u_zinset[k] <= 0.;              // un écran entouré d'un cadre : l'effet s'arrête au bord extérieur du cadre
    if (inside) { hit = k; uv = lq/(2.*u_zhalf[k]) + 0.5; }
  }
  if (hit < 0) { o = vec4(0.); return; }
  float I = u_zI[hit], ph = u_zph[hit], m = 1.;
  if (u_sk > 0) {                                      // effets dessinés dans l'écran (repère 0..1 de l'écran)
    float u = u_dir == 0 ? uv.x : u_dir == 1 ? 1. - uv.x : u_dir == 2 ? uv.y : 1. - uv.y, e = 0.012;
    float tri = 1. - abs(2.*ph - 1.);
    if (u_sk == 1) { float x = ph*(1. + 2.*u_w) - u_w; m = 1. - smoothstep(u_w*0.5, u_w*0.5 + e, abs(u - x)); }
    else if (u_sk == 2) { float f = ph*2.; m = f < 1. ? 1. - smoothstep(f, f + e, u) : smoothstep(f - 1., f - 1. + e, u); }
    else if (u_sk == 3) m = step(0.5, fract(u*u_cnt - ph));
    else if (u_sk == 4) { vec2 h = u_zhalf[hit], d = (uv - 0.5)*2.*h; float r = length(d)/length(h); m = 1. - smoothstep(tri, tri + e, r); }
    else if (u_sk == 5) { float d = abs(u - 0.5)*2.; m = 1. - smoothstep(tri, tri + e, d); }
  }
  I *= m;
  vec3 c = u_zcol[hit];
  if (u_mode == 0) o = vec4(0., 0., 0., 1. - I);
  else if (u_mode == 1) o = vec4(c, I);
  else o = vec4(c*I, 1.);
}`;

const FULL_FRAME = { scale: 1, x: 0, y: 0, rot: 0 };
const NO_FX = { bri: 1, con: 1, sat: 1, hue: 0, inv: 0, mirror: 0, pix: 0, rgb: 0, tint: '#ffffff', tintAmt: 0, strobe: 0, pulse: 0, zoom: 0, audio: 0 };

export class Engine {
  /** role : 'output' (fenêtre de sortie, pleine résolution, son) ou 'preview' (aperçu de la régie, allégé). */
  constructor({ role = 'preview', maxW = 0 } = {}) {
    this.role = role; this.maxW = maxW;
    const canvas = this.canvas = document.createElement('canvas');
    const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2 indisponible sur ce navigateur.');
    canvas.addEventListener('webglcontextlost', e => {
      e.preventDefault(); this.lost = true;
      // Les vidéos gardaient leur place dans la carte graphique pendant la panne : elle n'en avait plus assez pour redémarrer, mur noir sans fin (Lenovo,
      // quatre sorties en 4K, 25/12 : 5,8 Go sur 6 occupés sans rien lire). rebuild() les rouvre.
      for (const s of this.sources.values()) s.src.release?.();
    });
    canvas.addEventListener('webglcontextrestored', () => this.rebuild());
    this.sources = new Map();       // id de source → {src, sig, used} ; id = clipId, ou « v<n>:<clipId> » pour une vidéo partageable
    this.gate = this.newGate();      // changements répétés : les vidéos s'ouvrent au rythme où la carte rend la mémoire des anciennes
    this.reprise = new Reprise();   // vidéos tombées en erreur : rouvertes seules (reprise.js)
    this.sidN = 0;
    this.rt = {};                   // layerId → état de lecture du calque
    this.initGL();
    this.audio = 0.5;               // niveau sonore 0..1 (0,5 = neutre tant que le micro est coupé)
    this.sinkId = '';               // périphérique de sortie du son (fenêtre de sortie ; '' = celui du Mac)
    this.hideLayers = null;         // Set d'ids de calques à ne pas rendre (sortie secondaire : retour, autre salle) ; null = tous
    this.outId = 'main';            // sortie dessinée : « Noir » peut en épargner une (live.dark)
    this.ownView = false;           // aperçu d'une autre sortie, dont les calques masqués diffèrent du mur : ne pas y mettre l'image du mur
    this.only = null;               // ce que cette sortie montre vraiment : null = toute la composition, { zone: id } ou { retour: true } (voir skipped)
    this.silent = false;            // sortie secondaire : jamais de son (le son ne sort que par la sortie principale)
    this.master = 1; this.light = 1; this.fps = 0; this._frames = 0; this._fpsT = performance.now(); this._last = performance.now();
  }
  /** Tout ce qui vit dans la carte graphique ; refait à l'identique après un arrêt du moteur graphique. */
  initGL() {
    const gl = this.gl;
    this.progs = {};
    for (const [name, frag] of Object.entries({ src: FRAG_SRC, plain: FRAG_PLAIN, blit: FRAG_BLIT, map: FRAG_MAP, gen: FRAG_GEN, frames: FRAG_FRAMES, light: FRAG_LIGHT })) this.progs[name] = this.program(frag);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.cw = 0; this.ch = 0; this.compT = this.layerT = this.mirrorT = null;
    this.mire = { cv: document.createElement('canvas'), tex: this.newTex(), sig: '' };
    this.masks = new Map();                                     // zoneId → {sig, tex} : masque d'une forme libre (dessinée à la main)
    const bt = this.newTex();                                   // 1 pixel noir opaque : le « fond noir » d'une zone
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.black = { src: { tex: bt, w: 1, h: 1, stretch: true } };
  }
  /** Le moteur graphique s'est arrêté puis relancé (pilote, carte saturée) : tout ce qui vivait dans la carte est recréé sur place. Avant, la page
   *  entière se rechargeait, régie comprise. Le show, la lecture en cours et le son choisi restent en mémoire : chaque clip repart calé
   *  sur son heure de lancement, sans fondu. */
  rebuild() {
    this.gate.onClosed = this.gate.onOpened = null;                                      // l'arrêt a déjà rendu la mémoire : rien à annoncer aux autres sorties
    for (const e of this.sources.values()) try { e.src.tex = e.src.fbo = null; e.src.dispose(); } catch { /* objet de l'ancien contexte */ }
    this.sources.clear(); this.rt = {}; this.mirror?.img?.close(); this.mirror = null; this.reprise = new Reprise(); this.gate = this.newGate();
    // Après un arrêt, Chromium affiche bien le canvas mais ne sait plus le relire (photo de secours, aperçu de la régie, bouton ⚑ : tout noir) tant que
    // sa surface n'a pas changé de taille (vérifié sur Mac et Lenovo, 25/12).
    const c = this.gl.canvas, w = c.width; c.width = w + 1; c.width = w;
    try { this.initGL(); } catch (e) { this.note?.('moteur graphique : reconstruction impossible, ' + e.message); return; }      // reperdu aussitôt : un autre rappel suivra
    this.lost = false; this.rebuilt = (this.rebuilt || 0) + 1;
    this.note?.('moteur graphique relancé : image reconstruite');
  }

  program(frag) {
    const gl = this.gl, p = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]]) {
      const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Shader : ' + gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.bindAttribLocation(p, 0, 'a_pos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Programme : ' + gl.getProgramInfoLog(p));
    const u = {};
    for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
    return { p, u };
  }
  use(name) { const pr = this.progs[name]; this.gl.useProgram(pr.p); return pr; }
  quad() { const gl = this.gl; gl.bindVertexArray(this.vao); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }
  newTex() {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    return t;
  }
  target(w, h) {
    const gl = this.gl, tex = this.newTex(), fbo = gl.createFramebuffer();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fbo };
  }

  setState(show, live) { this.remember(live); this.show = show; this.live = live; }

  ensureSize() {
    const { comp } = this.show, gl = this.gl;
    const k = this.maxW && comp.w > this.maxW ? this.maxW / comp.w : 1;
    const w = Math.max(16, Math.round(comp.w * k)), h = Math.max(16, Math.round(comp.h * k));
    if (w === this.cw && h === this.ch) return;
    for (const t of [this.compT, this.layerT]) if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); }
    this.cw = w; this.ch = h;
    this.compT = this.target(w, h); this.layerT = this.target(w, h);
    this.mire.sig = '';
  }

  /** Un clip « enchaîner la suite » vient de finir. Une seule fois par lancement : après une reconstruction du moteur, la source recréée finit une
   *  deuxième fois et le conducteur avançait tout seul. */
  finished(clipId, t0) { const k = clipId + '@' + t0, d = this.done ||= new Set(); if (d.has(k)) return; if (d.size > 500) d.clear(); d.add(k); this.onEnded?.(clipId); }

  /** File d'ouverture ; onVideoClosed (sortie) prévient les autres sorties. */
  newGate() { const g = new Ouvertures(); g.onClosed = n => this.onVideoClosed?.(n); g.onOpened = (...a) => this.onVideoOpened?.(...a); return g; }

  source(clipId, now, clipObj) {
    const clip = clipObj || this.show.clips[clipId];
    if (!clip) return null;
    const sig = sourceSig(clip);
    let e = this.sources.get(clipId), old = null;
    if (e && e.sig !== sig) { old = e; this.sources.delete(clipId); e = null; }      // fichier remplacé : l'ancienne image reste jusqu'à la nouvelle
    // Vidéo tombée en erreur (décodeur perdu, fichier momentanément absent) : rouverte, d'abord vite puis de plus en plus rarement.
    if (e?.src.failed) { this.reprise.fail(clipId, now); if (this.reprise.due(clipId, now)) { this.reprise.opened(clipId); old = e; this.sources.delete(clipId); e = null; } }
    // Aucune image possible, mais une copie lisible vient d'être fabriquée : on y passe.
    if (e?.src.noPicture && this.videoUrl?.(clip.src)) { e.src.dispose(); this.sources.delete(clipId); e = null; }
    if (!e) {
      const src = createSource(this, clip);
      if (!src) return null;
      if (old) { src.adopt?.(old.src); old.src.dispose(); }        // sa dernière image reste affichée jusqu'à la nouvelle
      src.key = clipId;                                             // une reprise par lecture : six zones sur le même fichier reviennent ensemble
      e = { src, sig, used: now, stamp: -1 };
      this.sources.set(clipId, e);
    } else e.src.setClip(clip);
    e.used = now;
    return e;
  }

  /** Rapproche l'état de lecture de chaque calque de ce que demande `live` (lancement, fondu, arrêt). */
  /** Calques à rendre : ceux de la scène que l'état de lecture désigne (live.sceneId), sinon la scène en cours d'édition. */
  layers() { return this.layersOf(this.held ?? this.live?.sceneId); }
  layersOf(id) { const { show } = this; return (id && show.scenes?.find(s => s.id === id)?.layers) || show.layers; }
  /** Calque inutile à cette fenêtre : masqué, hors de la seule zone montrée, ou écran retour (qui prend ses fichiers lui-même). Ni
   *  dessiné ni décodé. Avant, chaque sortie relisait toutes les vidéos du mur : avec quatre sorties, 18 lectures de 4K pour 10
   *  utiles, et le mur principal tombait de 58 à 15 images par seconde et par vidéo. */
  skipped(layer, rt) {
    if (this.hideLayers?.has(layer.id)) return true;
    const o = this.only; if (!o) return false;
    if (o.retour) return true;
    const zr = this.zoneRect({ zone: o.zone }, null); if (!zr) return false;
    const rects = [rt.cur, rt.prev].filter(Boolean).map(x => ({ r: this.zoneRect(layer, this.show.clips[x.clipId]) }));
    if (rects.length && layer.opaque && layer.zone) { const r = this.zoneRect(layer, null); if (r) rects.push({ r }); }      // « Fond noir » : le calque couvre aussi sa propre zone
    const a = rects.length && this.boxOf(rects), b = this.boxOf([{ r: zr }]);
    if (!rects.length || !a || !b) return false;                    // calque plein écran : utile
    const m = 4;                                                    // boxOf ajoute 2 px de chaque côté : deux zones bord à bord ne se recouvrent pas
    return a[0] + m >= b[0] + b[2] || b[0] + m >= a[0] + a[2] || a[1] + m >= b[1] + b[3] || b[1] + m >= a[1] + a[3];
  }
  /** Taille et décalage du contenu dans sa zone (parts de zone), d'après l'ajustement, le recadrage et l'échelle du clip. */
  fitOf(src, clip, rect) {
    const side = v => Math.min(0.45, Math.max(0, +v || 0)), cl = side(clip.cropL), cr = side(clip.cropR), ct = side(clip.cropT), cb = side(clip.cropB);
    const Ac = rect ? rect.px / rect.py : this.cw / this.ch, As = (src.w * (1 - cl - cr)) / (src.h * (1 - ct - cb)) || Ac;
    let sx = 1, sy = 1;
    const fit = src.stretch ? 'stretch' : clip.fit, k = Math.max(0.01, +clip.scale || 1);
    if (fit === 'contain') { if (As > Ac) sy = Ac / As; else sx = As / Ac; }
    else if (fit !== 'stretch') { if (As > Ac) sx = As / Ac; else sy = Ac / As; }
    return { cl, cr, ct, cb, Ac, sx: sx * k, sy: sy * k, ox: (+clip.x || 0) * 0.5, oy: (+clip.y || 0) * 0.5 };
  }
  /** Vidéos de cette sortie entièrement cachées par des calques au-dessus (id de source → true) : elles gardent leur image mais ne sont
   *  plus décodées (VideoSource.update). Au moindre doute (transparence, effet, forme, rotation, fondu en cours, son à jouer), la
   *  vidéo continue. HP à puce Intel : deux vidéos sur six étaient lues derrière quatre zones qui remplissaient l'image. */
  hiddenVideos() {
    const out = new Map(), { show } = this, comp = show.comp; if (this.role !== 'output') return out;
    const now = [], soon = [];                                     // rectangles pleins au-dessus : à cet instant / dès la fin d'un fondu court
    const solid = (x, layer) => {
      const clip = x && show.clips[x.clipId], src = clip && this.sources.get(x.sid)?.src;
      if (!src?.ready || src.error || !opaqueFile(clip)) return null;
      const rect = this.zoneRect(layer, clip); if (!this.simple(clip, layer.fx || NO_FX, rect, null)) return null;
      const f = this.fitOf(src, clip, rect); return paintedBox(rect, comp, [f.sx, f.sy], [f.ox, f.oy]);
    };
    for (const layer of [...this.layers()].reverse()) {
      const rt = this.rt[layer.id]; if (!rt || (!rt.cur && !rt.prev) || this.skipped(layer, rt)) continue;
      rt.offAt = layer.mute || layer.opacity <= 0 ? rt.offAt || Date.now() : 0;      // calque éteint depuis 3 s : inutile de le décoder ; avant, il doit pouvoir revenir à l'instant
      for (const x of [rt.cur, rt.prev]) {
        const clip = x && show.clips[x.clipId]; if (clip?.type !== 'video' || !x.sid) continue;
        let hid = clip.end !== 'next' && rt.offAt > 0 && Date.now() - rt.offAt > 3000;
        if (!hid && clip.end !== 'next' && soon.length) {                  // « enchaîner la suite » : sa fin déclenche la suite, elle doit jouer
          const r = this.zoneRect(layer, clip), b = r && this.boxOf([{ r }]), k = comp.w / this.cw, box = b ? [b[0] * k, (this.ch - b[1] - b[3]) * k, (b[0] + b[2]) * k, (this.ch - b[1]) * k] : paintedBox(null, comp);
          const src = this.sources.get(x.sid)?.src;
          if (r && !r.rot && !r.H) { const p = paintedBox(r, comp); if (p) box.splice(0, 4, ...p); }      // boxOf ajoute 2 px de marge : inutile sur une zone droite
          hid = (isCovered(box, now) || (x === rt.cur && (!(rt.t >= 1) || src?.covered) && isCovered(box, soon))) && !this.audible(layer, clip, src);
        }
        out.set(x.sid, hid && out.get(x.sid) !== false);           // vidéo partagée par plusieurs zones : cachée partout ou nulle part
      }
      if (layer.mute || layer.opacity < 1 || (layer.blend && layer.blend !== 'normal')) continue;
      const a = solid(rt.prev, layer), b = solid(rt.cur, layer), full = rt.started && rt.t >= 1, add = (l, x) => { if (x) l.push(x); };
      if (rt.cur && !rt.prev && full) add(now, b);
      else if (rt.cur && rt.prev && !rt.started) add(now, a);                                                            // l'ancien clip tient encore toute la place
      else if (rt.cur && rt.prev && a && b && String(a) === String(b) && (rt.tr || 'fade') === 'fade') add(now, b);      // fondu enchaîné entre deux images pleines
      if (rt.cur && rt.started && (full || (rt.fade <= 600 && (rt.tr || 'fade') === 'fade'))) add(soon, b);
      if (layer.opaque && layer.zone && rt.cur && (rt.prev || full)) { const r = this.zoneRect(layer, null); if (r && !r.rot && !r.shape && !r.H) add(now, paintedBox(r, comp)); }
      soon.push(...now.filter(x => !soon.includes(x)));
    }
    return out;
  }
  /** Cette vidéo s'entend-elle ? (volume, muet, calque éteint ; une vidéo sans piste son ne s'entend jamais) */
  audible(layer, clip, src) {
    if (this.silent || this.live?.mute || !(+clip.volume > 0) || layer.mute || layer.opacity <= 0) return false;
    return !src?.silentFile?.();
  }
  /** Source d'un clip de calque ; ouverte maintenant (calque de nouveau utile), elle démarre calée sur le lancement du clip. */
  sourceOf(x, clip, now) {
    const id = x.sid || x.clipId, old = this.sources.get(id), e = this.source(id, now, clip);
    if (e && e !== old) { const k = this.shareKey(clip); if (k) e.share = k; e.t0 = x.t0 || now; e.src.pausedAt = this.pausedOf(x); e.src.start(e.t0); }
    return e;
  }
  /** Instant de pause du clip d'un calque (0 = il joue). À poser avant start() : une vidéo rouverte en pause se cale sur l'image arrêtée. */
  pausedOf(x) { const L = this.live?.layers?.[x.layer]; return L?.clipId === x.clipId && +L.pausedAt || 0; }
  /** Très forte surcharge à plusieurs sorties (file d'ouverture, ouvertures.js) : une colonne qui doit attendre attend ENTIÈRE (sinon les textes et images changeaient
   *  jusqu'à 4 s avant les vidéos), et une colonne en train de s'ouvrir est montrée avant la suivante : cliquées toutes les 300 ms, chacune chassait la précédente avant
   *  son image et le mur restait figé sur l'ancienne (HP, 26/12 : aucune colonne montrée en une minute). La dernière demandée gagne ; si une autre sortie vient d'en
   *  ouvrir une, celle-ci prend la même. Un calque arrêté, un texte lancé seul, l'écran retour : jamais retardés. Rend null, ou calque → lancement à suivre (undefined = attendre). */
  paced(now, layers) {
    const g = this.gate, H = this.colSeen; this.colGo = null;
    if (this.role !== 'output' || !this.gated || this.only?.retour) return null;
    if (!g.mesure && !(g.heavy && g.shared(now))) { this.colIn = Math.max(this.colIn || 0, g.col || 0); return null; }
    const { show, live } = this, clipOf = L => L?.clipId && show.clips[L.clipId], differs = (l, L) => { const rt = this.rt[l.id]; return rt && rt.key !== null && rt.key !== L.clipId + '@' + L.t0; };
    const news = layers.map(l => [l, live.layers?.[l.id]]).filter(([l, L]) => clipOf(L) && differs(l, L)), opens = news.filter(([l, L]) => clipOf(L).type === 'video' && this.rt[l.id].cur?.clipId !== L.clipId);
    // Rien à espacer : la dernière colonne ouverte est aussi celle d'ici, sinon elle passerait plus tard pour une colonne manquée et reviendrait par-dessus un clip lancé depuis.
    const n = this.colonne(opens.map(([, L]) => clipOf(L)));
    if (!g.spaced(now, n)) { this.colIn = Math.max(this.colIn || 0, g.col || 0); return null; }
    // Plus d'une seconde après si c'est la principale : cette sortie a pu rester bloquée, et un nouveau clic est arrivé entre-temps.
    // Une autre sortie vient d'ouvrir une colonne que celle-ci n'a pas prise (un clic est arrivé entre les deux dessins) : la même ici.
    const other = g.col > (this.colIn || 0) && now - g.launchAt < (this.follows?.() ? g.gap : 1000) && now >= g.launchAt && H?.get(g.col), join = new Map(other ? layers.filter(l => clipOf(other.get(l.id)) && clipOf(live.layers?.[l.id]) && differs(l, other.get(l.id))).map(l => [l.id, other.get(l.id)]) : []);
    if (![...join].some(([id, L]) => this.rt[id].cur?.clipId !== L.clipId)) join.clear();      // déjà cette colonne ici, relancée depuis : la rejoindre la ferait revenir en arrière
    if (!opens.length && !join.size) return null;
    const last = Math.max(...opens.map(([, L]) => L.t0)), cols = new Set(opens.map(([, L]) => L.t0));
    const showing = now - (this.colAt || 0) < 2500 && now >= this.colAt && layers.some(l => { const rt = this.rt[l.id], s = rt?.cur && !rt.started && !this.skipped(l, rt) && this.sources.get(rt.cur.sid)?.src; return s && s.v && !s.failed && !s.ready; });
    // La principale choisit, les autres prennent la sienne : l'attente finit au même instant partout, et un clic arrivé à ce moment-là faisait ouvrir deux colonnes différentes (1 essai
    // sur 3 sur Mac, 26/12). Une principale qui n'ouvre rien ne bloque les autres que LEAD_MS ; la colonne qu'elle a déjà choisie n'attend pas (sortie restée bloquée plus d'une seconde).
    const lead = last !== g.col && !!this.follows?.() && now >= g.launchAt && now - g.launchAt < g.gap + LEAD_MS;
    if (!join.size && !showing && !lead && g.may(now, false, last, n)) { this.colIn = this.colGo = last; this.colAt = now; g.chosen(now, last); return null; }
    if (join.size) { this.colIn = this.colGo = g.col; this.colAt = now; }
    return new Map([...news.filter(([, L]) => cols.has(L.t0)).map(([l]) => [l.id, undefined]), ...join]);
  }
  /** Place que prendra une colonne sur la carte, toutes sorties comprises, en Full HD : la même vidéo dans plusieurs zones ne s'ouvre qu'une fois, une 4K déjà vue compte pour quatre. */
  colonne(clips) { const V = new Map(clips.map(c => [this.shareKey(c) || c, this.tailles?.get(c.src) || 1])), n = [...V.values()].reduce((a, x) => a + x, 0); return n + (this.murs?.(n) || 0); }
  /** Scène demandée alors que la carte n'a plus de place (ou très chargée) : l'ancienne reste ENTIÈRE à l'écran jusqu'à ce que la nouvelle puisse s'ouvrir. Ses calques étaient supprimés tout de suite
   *  et les nouvelles vidéos attendaient : mur vide jusqu'à 3,9 s ; les laisser passer dépassait la mémoire de la carte (simulation, 26/12). La dernière demandée gagne, la principale choisit, comme pour
   *  les colonnes (paced). Rend 'garde' (ne rien changer), les lancements d'une scène déjà ouverte par une autre sortie, ou null. */
  retained(now) {
    const g = this.gate, { show, live } = this, id = live?.sceneId || ''; this.held = null; this.sceneGo = null;
    const passe = last => { this.sceneOn = id; this.eteinte = false; if (last) { this.colIn = Math.max(this.colIn || 0, last); this.colAt = now; } return null; };
    if (this.role !== 'output' || !this.gated || this.only?.retour || this.sceneOn === undefined || !(g.mesure || (g.heavy && g.shared(now)))) return passe();
    const recent = g.col > (this.colIn || 0) && now >= g.launchAt && now - g.launchAt < (this.follows?.() ? g.gap : 1000);
    if (this.sceneOn === id && !recent) return passe();
    const layers = this.layersOf(id), L = layers.map(l => live.layers?.[l.id]).filter(L => L?.clipId && show.clips[L.clipId]?.type === 'video');
    const last = Math.max(0, ...L.map(L => L.t0)), n = this.colonne(L.map(L => show.clips[L.clipId])), plein = L.length > 0 && last !== g.col && g.spaced(now, n);
    // Une autre sortie a déjà ouvert une scène ou une colonne que celle-ci n'a pas vue passer (un nouvel ordre est arrivé entre deux dessins) : la même ici d'abord, sinon les deux écrans
    // restaient différents toute l'attente. Même scène que celle du mur et que celle demandée : c'est l'affaire de paced.
    const autre = recent && plein && this.colSeen?.get(g.col);
    if (autre && !(autre.scene === id && this.sceneOn === id) && (!autre.scene || show.scenes?.some(s => s.id === autre.scene)) && (autre.scene !== this.sceneOn || [...autre].some(([k, x]) => this.rt[k] && this.rt[k].cur?.clipId !== x.clipId))) {
      this.held = this.sceneOn = autre.scene; this.sceneGo = this.colIn = g.col; this.colAt = now; return new Map(Object.entries(autre.tout));
    }
    if (this.sceneOn === id || !L.length || layers.some(l => this.rt[l.id])) return passe();
    if (!plein) return passe(last);
    const vieux = this.layersOf(this.sceneOn), montre = vieux.some(l => !l.mute && l.opacity !== 0 && [this.rt[l.id]?.cur, this.rt[l.id]?.prev].some(x => x && this.sources.get(x.sid || x.clipId)?.src.ready));
    // Celle qui s'ouvre est montrée avant la suivante : demandées toutes les 300 ms, chacune chassait la précédente avant sa première image et le mur restait vide.
    const ouvre = !montre && now >= this.colAt && now - this.colAt < 2500 && vieux.some(l => { const x = this.rt[l.id]?.cur, s = x && this.sources.get(x.sid)?.src; return s?.v && !s.failed && !s.ready; });
    // Mur au noir : l'ancienne scène se ferme tout de suite (elle ne doit pas revenir à la fin du noir) et rend sa place ; la nouvelle attend sans que rien ne se voie.
    const noir = this.master === 0; if (noir) { this.eteinte = true; for (const l of vieux) delete this.rt[l.id]; }
    // Noir levé pendant l'attente : l'ancienne scène n'existe plus, la nouvelle s'ouvre tout de suite. Rien ici ni sur les autres sorties : attendre laisserait le mur vide. Une sortie « zone » vide attend avec le mur, sinon elle ouvrait la scène pour tout le monde.
    else if (!montre && !ouvre && (this.eteinte || !this.jouent?.())) { g.scene(now); return passe(last); }
    const lead = !!this.follows?.() && now >= g.launchAt && now - g.launchAt < g.gap + LEAD_MS;
    if (!ouvre && !lead && g.may(now, false, last, n)) { this.sceneGo = last; g.chosen(now, last); return passe(last); }
    // Scène demandée mise en pause pendant l'attente : ce que montre le mur se fige aussi.
    const pause = L.every(x => +x.pausedAt) && Math.max(...L.map(x => +x.pausedAt));
    if (pause) for (const l of vieux) { const x = this.rt[l.id]?.cur, e = x && this.sources.get(x.sid); if (e && !e.src.pausedAt) e.src.pausedAt = pause; }
    this.held = this.sceneOn; return 'garde';
  }
  /** Colonnes reçues, par heure de lancement : voir paced. */
  remember(live) {
    if (this.role !== 'output' || !this.gated) return; const H = this.colSeen ||= new Map();
    for (const [id, L] of Object.entries(live?.layers || {})) if (L?.clipId && L.t0) { if (!H.has(L.t0)) { H.set(L.t0, new Map()); Object.assign(H.get(L.t0), { scene: live.sceneId || '', tout: { ...live.layers } }); } H.get(L.t0).set(id, L); }
    const der = Math.max(...H.keys()), seen = H.get(der); if (seen && Object.values(live?.layers || {}).some(L => L?.t0 === der)) seen.tout = { ...live.layers };      // calque arrêté ou mis en pause depuis : à jour
    while (H.size > 40) H.delete(H.keys().next().value);
  }
  syncLayers(now) {
    const scene = this.retained(now); if (scene === 'garde') return;
    const { show, live } = this, layers = this.layers(), restarts = [];
    for (const id of Object.keys(this.rt)) if (!layers.some(l => l.id === id)) delete this.rt[id];      // avant les lancements : l'ancienne scène ne compte plus comme « autre calque »
    if (this.sceneFirst === undefined && layers.length) { this.sceneFirst = true; this.gate.scene(now); }      // sortie qui s'ouvre
    const paced = scene || this.paced(now, layers); if (this.sceneGo) this.colGo = this.sceneGo;
    for (const layer of layers) {
      if (paced?.has(layer.id) && !paced.get(layer.id)) { this.rt[layer.id].waited = true; continue; }
      const L = paced?.get(layer.id) || live.layers?.[layer.id] || { clipId: null, t0: 0 };
      const rt = this.rt[layer.id] || (this.rt[layer.id] = { cur: null, prev: null, key: null, fade: 0, fadeT0: 0, started: true });
      const clipId = L.clipId && show.clips[L.clipId] ? L.clipId : null;
      const key = clipId + '@' + L.t0;
      if (key === rt.key) continue;
      const first = rt.key === null;
      rt.key = key;
      rt.at = +L.at || L.t0;                               // instant du lancement (la régie le garde à la pause, à la reprise et sur « Recommencer ») : voir retourPick
      rt.t0 = L.t0;                                        // aussi pour une relance : l'écran retour y lit le départ du chrono
      if (rt.cur && rt.cur.clipId === clipId) { rt.cur.t0 = L.t0;
        const only = L.doux === L.t0 && this.sources.get(rt.cur.sid);                  // vitesse changée : la lecture continue, seule sa référence bouge
        if (only && this.usersOf(rt.cur.sid).length === 1) { only.t0 = only.src.t0 = L.t0; continue; }
        restarts.push({ rt, t0: L.t0, clip: show.clips[clipId] }); continue; }   // relance du même clip (aussi pause / reprise)
      const early = rt.started && rt.prev && rt.t < 0.5;                               // relancé au début d'un fondu : l'ancien clip, encore le plus visible, reste
      rt.from = early && !clipId ? rt.t : 0;                                           // arrêté à ce moment-là : il finit de s'effacer d'où il en est, sans remonter à 100 %
      rt.prev = rt.started && !early ? rt.cur : rt.prev;
      rt.cur = clipId ? { clipId, t0: L.t0, layer: layer.id } : null;
      rt.fade = Math.max(0, +(L.fade ?? layer.fade ?? 0.5)) * 1000;
      rt.tr = L.tr || 'fade';
      rt.started = false; rt.t = 0;
      rt.late = first || (!rt.waited && !paced?.has(layer.id) && now - L.t0 > rt.fade + 2500); rt.waited = false;      // fenêtre ouverte en cours de show : pas de fondu
      if (rt.cur) { this.columning = this.colGo || L.t0 || 1; try { this.launch(rt, show.clips[clipId], L.t0, now, null, this.skipped(layer, rt)); } finally { this.columning = 0; } }      // les autres ouvertures sont isolées (ouvertures.js)
    }
    // Relances : une vidéo partagée repart sur place si tous ses calques repartent au même instant (scène relancée, mise en
    // pause ensemble) ; sinon le calque relancé prend sa propre lecture et les autres zones continuent sans à-coup.
    const done = new Set();
    for (const r of restarts) {
      if (!this.sources.has(r.rt.cur.sid)) { this.launch(r.rt, r.clip, r.t0, now, r.rt.cur.sid, true); continue; }   // calque inutile à cette sortie : rien d'ouvert
      const sid = r.rt.cur.sid, k = this.sources.get(sid)?.share;
      // Une autre lecture de la même vidéo vient de repartir au même instant : ce calque la rejoint (les lectures se regroupent).
      const join = k && [...this.sources].find(([id, e]) => id !== sid && e.share === k && e.t0 === r.t0);
      if (join) { r.rt.cur.sid = join[0]; continue; }
      if (done.has(sid)) continue;
      const together = this.usersOf(sid).every(u => restarts.some(x => x.rt === u && x.t0 === r.t0));
      if (together) { done.add(sid); const e = this.source(sid, now, r.clip); if (e) { e.src.pausedAt = this.pausedOf(r.rt.cur); e.src.start(r.t0); e.t0 = r.t0; } }
      else this.split(r.rt, r.clip, r.t0, now);
    }
  }

  /** Réglages qui permettent à plusieurs zones de partager UNE lecture d'une même vidéo (même fichier, vitesse, découpe, fin).
   *  HP à puce Intel : la même vidéo dans 5 zones était décodée 5 fois → 30 images/s et saccades. Chaque zone l'affiche
   *  toujours en entier, avec son propre cadrage et ses effets (ils viennent du clip, pas de la source). Pas pour « enchaîner
   *  la suite » : chaque clip doit voir sa propre fin. */
  shareKey(clip) {
    if (clip?.type !== 'video' || clip.end === 'next' || !clip.src) return null;
    return [sourceSig(clip), +clip.speed || 1, +clip.start || 0, +clip.stop || 0, clip.end || 'loop'].join('|');
  }
  /** Ce calque quitte une lecture partagée avec d'autres zones pour la sienne. Son ancienne image reste au mur jusqu'à la première nouvelle : elle
   *  passait au noir le temps d'ouvrir la vidéo. */
  split(rt, clip, t0, now) {
    const old = { ...rt.cur }; this.launch(rt, clip, t0, now, old.sid);
    if (rt.cur.sid === old.sid || rt.prev || !rt.started || !this.sources.get(old.sid)?.src.ready || this.sources.get(rt.cur.sid)?.src.ready) return;
    rt.prev = old; rt.started = false; rt.fade = rt.t = rt.from = 0;
  }
  /** Le moment du lancement change-t-il l'image ? (compte à rebours, texte défilant, effet, diaporama, vidéo « enchaîner »). Une caméra, une fenêtre
   *  capturée ou une image se partagent toujours : les rouvrir coûtait un noir et doublait leur son. */
  timed(clip) { return clip.type === 'gen' || clip.type === 'slideshow' || clip.type === 'video' || (clip.type === 'text' && (clip.mode === 'countdown' || !!clip.scroll)); }
  /** Calques qui affichent cette source (clip en cours ou en train de s'effacer). */
  usersOf(sid) { return Object.values(this.rt).filter(rt => rt.cur?.sid === sid || rt.prev?.sid === sid); }
  /** Source encore demandée par un calque (ou dessinée par l'écran retour, dont la vidéo de repos n'a pas de calque) ? Une source qui s'efface, ou qui attend d'être libérée
   *  (1,5 s après son dernier dessin), ne compte plus : comptée, l'alerte « trop lourd » était retenue avec elle, puis perdue à sa fermeture (HP, 27/12 : retour à 60 et vidéo arrêtée 1,1 à 1,6 s). */
  demanded(sid) {
    if (this.only?.retour) { const e = this.sources.get(sid); return !!e && (e.stamp >= this.stamp - 1 || Date.now() - e.used <= 100); }      // un clip « retour » recouvert par un autre reste le clip en cours de son calque, sans être dessiné
    return this.usersOf(sid).some(rt => rt.cur?.sid === sid);
  }
  /** Clips affichés par une source (vumètres : la régie attend un niveau par clip). */
  clipsOf(sid) {
    const ids = new Set();
    for (const rt of Object.values(this.rt)) for (const x of [rt.cur, rt.prev]) if (x?.sid === sid) ids.add(x.clipId);
    return ids.size ? [...ids] : [sid];
  }
  /** Démarre le clip d'un calque à t0 : une vidéo déjà lancée au même instant avec les mêmes réglages (scène qui remplit
   *  plusieurs zones) est rejointe au lieu d'être ouverte une fois de plus. `avoid` = source à quitter (relance d'un seul calque). */
  launch(rt, clip, t0, now, avoid, later) {
    const k = this.shareKey(clip);
    let sid = rt.cur.clipId;
    // Même clip sur un autre calque, lancé à un autre moment (compte à rebours, effet, diaporama) : chacun sa source, sinon le dernier décalait l'autre.
    if (!k && this.timed(clip) && Object.values(this.rt).some(x => x !== rt && [x.cur, x.prev].some(y => y?.sid === sid && y.t0 !== t0))) sid = 'c' + (++this.sidN) + ':' + rt.cur.clipId;
    if (k) {
      sid = null;
      for (const [id, e] of this.sources) if (id !== avoid && e.share === k && e.t0 === t0) { sid = id; break; }
      // Même vidéo, ouverte il y a moins de 1,5 s et dont plus personne ne se sert : elle repart au lieu d'ouvrir un décodeur de plus.
      if (!sid && !later) for (const [id, e] of this.sources) if (id !== avoid && e.share === k && e.src.idle && !e.src.error && !this.usersOf(id).length) { sid = id; e.src.renew = true; break; }
      // Pas encore ouverte (calques masqués ici) : même lecture que l'autre calque lancé au même instant, pour n'en ouvrir qu'une plus tard.
      if (!sid) for (const x of Object.values(this.rt)) if (x !== rt && x.cur?.sid && x.cur.sid !== avoid && !this.sources.has(x.cur.sid) && x.cur.t0 === t0 && this.shareKey(this.show.clips[x.cur.clipId]) === k) { sid = x.cur.sid; break; }
      sid ||= 'v' + (++this.sidN) + ':' + rt.cur.clipId;
    }
    rt.cur.sid = sid;
    // Calque inutile ici : rien à ouvrir (voir sourceOf s'il le redevient). Mais un clip relancé juste après son arrêt a encore sa source : elle repart.
    if (later && !this.sources.has(sid)) return;
    const had = this.sources.get(sid), e = this.source(sid, now, clip), fresh = e !== had;
    if (!e) return;
    if (k) e.share = k;
    if (fresh || !k || e.t0 !== t0) { e.src.pausedAt = this.pausedOf(rt.cur); e.src.start(t0); e.t0 = t0; }
  }

  /** Masque d'une forme libre : le polygone dessiné, blanc sur noir, dans une texture (ligne 0 = haut de la zone, retournée à l'envoi). */
  maskTex(z) {
    if (z.shape !== 'libre' || !validPoly(z.poly)) return null;
    const gl = this.gl, sig = JSON.stringify([z.poly, z.extra || null]) + '|' + Math.round(z.src.w) + 'x' + Math.round(z.src.h);
    let m = this.masks.get(z.id);
    if (m && m.sig === sig) return m.tex;
    if (!m) { m = { sig: '', tex: this.newTex(), cv: document.createElement('canvas') }; this.masks.set(z.id, m); }
    m.sig = sig;
    const W = Math.max(64, Math.min(1024, Math.round(z.src.w))), H = Math.max(64, Math.min(1024, Math.round(z.src.h))), cv = m.cv, ctx = cv.getContext('2d');
    cv.width = W; cv.height = H;
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#fff';
    for (const g of shapeGroups(z)) { ctx.beginPath(); g.forEach(([u, v], j) => ctx[j ? 'lineTo' : 'moveTo'](u * W, v * H)); ctx.closePath(); ctx.fill(); }   // union des formes collées
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, m.tex);         // unité 1 : ne touche pas à la texture en cours sur l'unité 0
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.activeTexture(gl.TEXTURE0);
    for (const id of this.masks.keys()) if (!this.show.slices.some(x => x.id === id)) { gl.deleteTexture(this.masks.get(id).tex); this.masks.delete(id); }
    return m.tex;
  }
  /** Programme map : la zone source est-elle un quadrilatère (coins libres dans la composition) ? */
  srcQuad(u, z) {
    const gl = this.gl, q = zoneQuad(z);
    gl.uniform1i(u.u_sq, q ? 1 : 0);
    if (!q) return;
    const { comp } = this.show, m = squareToQuad(q.map(([x, y]) => [x / comp.w, y / comp.h]));
    gl.uniform3f(u.u_sh0, m[0], m[1], m[2]); gl.uniform3f(u.u_sh1, m[3], m[4], m[5]); gl.uniform3f(u.u_sh2, m[6], m[7], m[8]);
  }
  /** Lie le masque d'une zone à l'unité de texture 1 (programme src ou map). */
  bindMask(u, tex) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tex || this.black.src.tex); gl.uniform1i(u.u_mask, 1);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Zone cible d'un calque : rectangle de la composition (px) ou null pour toute l'image. */
  zoneRect(layer, clip) {
    if (clip?.type === 'gen' && (clip.kind === 'cadres' || clip.kind === 'lumiere')) return null;   // cadres et effets lumière : toujours sur toute la composition
    const id = clip?.zone === 'all' ? '' : (clip?.zone || layer.zone || '');
    const z = id && this.show.slices.find(x => x.id === id);
    if (!z) return null;
    const { comp } = this.show;
    const mask = this.maskTex(z), q = zoneQuad(z), shape = z.shape === 'libre' ? (mask ? 6 : 0) : (SHAPE_INDEX[z.shape] || 0);
    if (q) {                                            // coins libres : le contenu est déformé dans le quadrilatère
      const L = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
      return { x: z.src.x / comp.w, y: z.src.y / comp.h, w: z.src.w / comp.w, h: z.src.h / comp.h, px: (L(q[0], q[1]) + L(q[3], q[2])) / 2, py: (L(q[0], q[3]) + L(q[1], q[2])) / 2, rot: 0, shape, mask, H: sliceMatrix({ dst: q }, comp.w, comp.h), q: q.map(([x, y]) => [x / comp.w * this.cw, y / comp.h * this.ch]) };
    }
    return { x: z.src.x / comp.w, y: z.src.y / comp.h, w: z.src.w / comp.w, h: z.src.h / comp.h, px: z.src.w, py: z.src.h, rot: (+z.src.rot || 0) * Math.PI / 180, shape, mask };
  }

  /** Rectangle [x, y, l, h] en pixels (origine en bas) qui contient ces zones ; null = toute la composition. */
  boxOf(list) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const it of list) {
      if (!it) continue;
      const r = it.r; if (!r) return null;
      const p = r.q || [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
        const c = Math.cos(r.rot), s = Math.sin(r.rot), hx = a * r.w * this.cw / 2, hy = b * r.h * this.ch / 2;
        return [(r.x + r.w / 2) * this.cw + c * hx - s * hy, (r.y + r.h / 2) * this.ch + s * hx + c * hy];
      });
      for (const [x, y] of p) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    }
    if (!(x1 >= x0 && y1 >= y0)) return null;
    x0 = Math.max(0, Math.floor(x0) - 2); y0 = Math.max(0, Math.floor(y0) - 2); x1 = Math.min(this.cw, Math.ceil(x1) + 2); y1 = Math.min(this.ch, Math.ceil(y1) + 2);
    return [x0, this.ch - y1, Math.max(0, x1 - x0), Math.max(0, y1 - y0)];
  }

  /** Dessin sans effet, transition, rotation ni forme : le petit programme suffit. */
  simple(clip, fx, rect, tr) {
    if (this.full || tr || +clip.rot || (rect && (rect.rot || rect.shape || rect.H))) return false;
    return +fx.bri === 1 && +fx.con === 1 && +fx.sat === 1 && ['hue', 'inv', 'mirror', 'pix', 'rgb', 'tintAmt', 'strobe', 'pulse', 'zoom', 'audio'].every(k => !+fx[k]);
  }
  drawSource(e, clip, alpha, fx, env, rect, tr) {
    const gl = this.gl, src = e.src, plain = this.simple(clip, fx, rect, tr), p = this.use(plain ? 'plain' : 'src'), u = p.u;
    if (!plain) gl.uniform1i(u.u_tr, tr ? tr.code : 0); if (!plain) { gl.uniform1f(u.u_trT, tr ? tr.t : 0); gl.uniform1f(u.u_trIn, tr?.in ? 1 : 0); }
    const { cl, cr, ct, cb, Ac, sx, sy, ox, oy } = this.fitOf(src, clip, rect);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src.tex); gl.uniform1i(u.u_tex, 0);
    if (rect) gl.uniform4f(u.u_rect, rect.x, 1 - rect.y - rect.h, rect.w, rect.h); else gl.uniform4f(u.u_rect, 0, 0, 1, 1);
    gl.uniform4f(u.u_crop, cl, cb, 1 - cr, 1 - ct);
    gl.uniform2f(u.u_size, sx, sy);
    gl.uniform2f(u.u_off, ox, -oy);
    gl.uniform1f(u.u_alpha, alpha); gl.uniform1i(u.u_premul, src.premul ? 1 : 0);
    if (plain) return this.quad();
    gl.uniform2f(u.u_res, this.cw, this.ch); gl.uniform1f(u.u_rrot, rect ? rect.rot : 0); gl.uniform1i(u.u_zshape, rect ? rect.shape : 0);
    const H = rect?.H; gl.uniform1i(u.u_zq, H ? 1 : 0);
    if (H) { gl.uniform3f(u.u_zh0, H[0], H[1], H[2]); gl.uniform3f(u.u_zh1, H[3], H[4], H[5]); gl.uniform3f(u.u_zh2, H[6], H[7], H[8]); }
    this.bindMask(u, rect?.mask);
    gl.uniform1f(u.u_rot, (+clip.rot || 0) * Math.PI / 180);
    gl.uniform1f(u.u_aspect, Ac);
    gl.uniform1f(u.u_beat, env.beat % 4096); gl.uniform1f(u.u_audio, env.audio);
    gl.uniform1f(u.u_bri, fx.bri); gl.uniform1f(u.u_con, fx.con); gl.uniform1f(u.u_sat, fx.sat); gl.uniform1f(u.u_hue, fx.hue);
    gl.uniform1f(u.u_inv, fx.inv); gl.uniform1f(u.u_pix, fx.pix); gl.uniform1f(u.u_rgb, fx.rgb);
    gl.uniform1f(u.u_strobe, +fx.strobe || 0); gl.uniform1f(u.u_pulse, fx.pulse); gl.uniform1f(u.u_zoom, fx.zoom);
    gl.uniform1f(u.u_audioAmt, fx.audio); gl.uniform1f(u.u_tintAmt, fx.tintAmt);
    gl.uniform1i(u.u_mirror, +fx.mirror || 0);
    gl.uniform3fv(u.u_tint, hexToRgb(fx.tint));
    this.quad();
  }

  /** Calcule la composition du moment. À appeler une fois par image, avant present(). */
  frame() {
    if (!this.show || this.lost) return;
    const gl = this.gl, { show, live } = this, now = Date.now(), pnow = performance.now();
    const dt = Math.min(0.25, (pnow - this._last) / 1000); this._last = pnow;
    this._frames++;
    if (pnow - this._fpsT >= 1000) { this.fps = Math.round(this._frames * 1000 / (pnow - this._fpsT)); this._frames = 0; this._fpsT = pnow; }
    this.ensureSize();
    this.syncLayers(now);
    const env = { beat: (now - (live.beat0 || 0)) / 60000 * (show.bpm || 120), audio: this.audio };
    this.stamp = (this.stamp || 0) + 1;
    const hid = this.hiddenVideos();
    const prep = (x, clip, rect) => {
      const e = this.sourceOf(x, clip, now); if (e) e.src.covered = hid.get(x.sid) === true;
      const tw = rect ? Math.max(2, Math.round(rect.w * this.cw)) : this.cw, th = rect ? Math.max(2, Math.round(rect.h * this.ch)) : this.ch;
      if (e && e.stamp !== this.stamp) { e.stamp = this.stamp; e.src.update(now, env, tw, th); }
      return e;
    };

    // Son d'une source partagée par plusieurs calques : le plus fort de leurs fondus (pas la somme : une seule lecture).
    const setGain = (e, g, clip) => { const l = g * Math.min(1, Math.max(0, +clip?.volume || 0)); if (e.gainStamp !== this.stamp) { e.gainStamp = this.stamp; e.level = l; } else e.level = Math.max(e.level, l); };

    gl.disable(gl.SCISSOR_TEST);                              // au cas où l'image précédente aurait été interrompue par une erreur
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.compT.fbo);
    gl.viewport(0, 0, this.cw, this.ch);
    gl.disable(gl.BLEND); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);

    for (const layer of this.layers()) {
      const rt = this.rt[layer.id];
      if (rt && this.skipped(layer, rt)) { if (this.role === 'output' || this.only) { rt.started = true; rt.prev = null; } continue; }       // rien à montrer ici (son état de lecture continue)
      if (!rt || (!rt.cur && !rt.prev)) continue;                                            // calque vide : rien à dessiner (même avec « Fond noir »)
      const opaqueRect = layer.opaque && layer.zone ? this.zoneRect(layer, null) : null;   // la zone cache ce qui est derrière, tant qu'un clip y joue
      if (rt.cur && show.clips[rt.cur.clipId]) {      // réglage changé sur un seul des clips d'une vidéo partagée (vitesse, fichier, découpe) : ce calque reprend sa propre lecture
        const c = show.clips[rt.cur.clipId], e0 = this.sources.get(rt.cur.sid);
        if (e0?.share && e0.share !== this.shareKey(c) && this.usersOf(rt.cur.sid).length > 1) this.split(rt, c, rt.t0, now);
      }
      const curClip = rt.cur && show.clips[rt.cur.clipId], prevClip = rt.prev && show.clips[rt.prev.clipId];
      const curRect = curClip ? this.zoneRect(layer, curClip) : null, prevRect = prevClip ? this.zoneRect(layer, prevClip) : null;
      if (rt.cur) rt.cur.layer = layer.id;
      const cur = rt.cur ? prep(rt.cur, curClip, curRect) : null;
      if (cur && live.layers?.[layer.id]?.clipId === rt.cur.clipId) cur.src.pausedAt = +live.layers[layer.id].pausedAt || 0;      // une autre colonne attend son tour (paced) : celle du mur garde sa pause
          // clip en pause (compte à rebours, vidéo…) : l'horloge de la source s'arrête à cet instant
      const prev = rt.prev ? prep(rt.prev, prevClip, prevRect) : null;
      // Clip illisible alors qu'un autre est à l'antenne : l'ancien reste sur le mur (jamais de noir surprise), la Santé passe au rouge.
      const broken = !!cur && cur.src.error && !cur.src.ready;
      if (!rt.started && (!rt.cur || !cur || cur.src.ready || cur.src.dormant || (broken ? !rt.prev : now - rt.t0 > 4000 && !rt.prev))) {      // lent à venir : l'ancien clip reste aussi longtemps qu'il faut
        rt.started = true;
        rt.fadeT0 = rt.late ? rt.t0 : Math.max(rt.t0, now - 20) - (rt.from || 0) * rt.fade;     // le fondu démarre quand l'image est prête
      }
      let t = 0;
      if (rt.started) t = rt.fade > 0 ? Math.min(1, (now - rt.fadeT0) / rt.fade) : 1;
      rt.t = t; if (rt.started && t >= 1) rt.prev = null;
      // Le son suit le fondu : le clip qui s'efface baisse, celui qui arrive monte (appliqué par la source à l'image suivante).
      const mute = layer.mute || layer.opacity <= 0;
      if (prev) setGain(prev, rt.prev && !mute ? 1 - t : 0, prevClip);
      if (cur) setGain(cur, rt.started && !mute ? t : 0, curClip);
      if (mute) continue;

      // Calque d'une zone : effacé, dessiné et recopié seulement dans le rectangle de la zone. Avant, chaque petit écran coûtait trois
      // fois toute la composition : avec dix zones sur un mur 4K, la carte graphique était à fond.
      const box = this.boxOf([rt.cur && curClip ? { r: curRect } : null, rt.prev && prevClip ? { r: prevRect } : null, opaqueRect ? { r: opaqueRect } : null]);
      if (box) { gl.enable(gl.SCISSOR_TEST); gl.scissor(...box); }
      const blend = () => {
        if (layer.blend === 'add') gl.blendFunc(gl.ONE, gl.ONE);
        else if (layer.blend === 'screen') gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
        else if (layer.blend === 'multiply') gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
        else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      };
      // Un seul clip sur le calque (pas de fondu enchaîné ni de « Fond noir ») : dessiné directement dans la composition, sans image
      // intermédiaire à effacer puis à recopier. Même résultat.
      if (!this.full && !opaqueRect && !rt.prev && cur && cur.src.ready && t > 0) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.compT.fbo); gl.viewport(0, 0, this.cw, this.ch);
        gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); blend();
        this.drawSource(cur, curClip, t * Math.min(1, layer.opacity), layer.fx || NO_FX, env, curRect, null);
        if (box) gl.disable(gl.SCISSOR_TEST);
        continue;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.layerT.fbo);
      gl.viewport(0, 0, this.cw, this.ch);
      gl.disable(gl.BLEND); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      // Fond noir à la forme de la zone : apparaît avec le clip (fondu d'entrée) et disparaît avec lui (fondu de sortie).
      const blackA = rt.prev ? (rt.cur ? 1 : 1 - t) : (rt.cur ? t : 0);
      if (opaqueRect && blackA > 0) this.drawSource(this.black, FULL_FRAME, blackA, NO_FX, env, opaqueRect);
      gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE);
      const fx = layer.fx || NO_FX;
      // Transition : simple fondu d'opacité, « par le noir » (l'ancienne descend puis la nouvelle monte), ou effet géométrique
      // (volet, glisser, iris, zoom) calculé par le shader ; un clip qui arrive sur un calque vide ou qui le quitte fond toujours.
      const both = !!(rt.prev && rt.cur), code = both ? transitionCode(rt.tr) : 0;
      let aOut = 1 - t, aIn = t;
      if (both && rt.tr === 'dip') { aOut = Math.max(0, 1 - 2 * t); aIn = Math.max(0, 2 * t - 1); }
      else if (code && code !== 5) { aOut = 1; aIn = 1; }
      const trOut = code && t < 1 ? { code, t, in: false } : null, trIn = code && t < 1 ? { code, t, in: true } : null;
      if (prev && prev.src.ready && rt.prev && t < 1 && aOut > 0) this.drawSource(prev, prevClip, aOut, fx, env, prevRect, trOut);
      if (cur && cur.src.ready && t > 0 && aIn > 0) this.drawSource(cur, curClip, aIn, fx, env, curRect, trIn);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.compT.fbo);
      gl.viewport(0, 0, this.cw, this.ch);
      blend();
      const b = this.use('blit');
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.layerT.tex); gl.uniform1i(b.u.u_tex, 0);
      gl.uniform1f(b.u.u_mul, 1); gl.uniform1f(b.u.u_alpha, Math.min(1, layer.opacity));
      this.quad();
      if (box) gl.disable(gl.SCISSOR_TEST);
    }
    gl.disable(gl.BLEND);

    // Sources qui ne servent plus : son coupé tout de suite, puis libérées (vidéo arrêtée, caméra relâchée).
    let active = 0; const idle = [];
    for (const [id, e] of this.sources) {
      if (e.stamp === this.stamp && e.src.sound) { e.src.level = e.gainStamp === this.stamp ? e.level : 0; e.src.sound(); }      // une seule fois par image, tous les calques vus
      if (e.src.v && !e.src.stream) { if (e.stamp >= this.stamp - 1 || now - e.used <= 100) active++; else idle.push({ id, used: e.used, ready: e.src.ready }); }
      if (e.stamp !== this.stamp && e.src.v && !e.src.v.muted) e.src.v.muted = true;
      // « Précédente » et non « en cours » : l'écran retour sert sa vidéo de repos après ce passage, dans presentRetour().
      // 100 ms : l'onglet Outputs dessine plusieurs sorties de suite avec ce moteur, chacune sans ses calques masqués.
      if (e.stamp < this.stamp - 1 && now - e.used > 100) e.src.rest?.();
      if (now - e.used > 1500) { e.src.dispose(); this.sources.delete(id); }
    }
    // La colonne suivante ne tiendrait pas : les vidéos qui ne servent plus se ferment tout de suite, sans attendre qu'elle soit demandée.
    const vite = this.gated && (this.gate.busy(now) || this.gate.full(now, Math.max(1, active) + (this.murs?.(Math.max(1, active)) || 0)));
    for (const id of toClose(idle, vite ? 0 : active, now, vite ? 300 : 1500)) { this.sources.get(id)?.src.dispose(); this.sources.delete(id); }

    this.drawMirror(pnow);

    const target = isDark(live, this.outId) ? 0 : (show.master?.opacity ?? 1);
    this.master += (target - this.master) * Math.min(1, dt * 10);
    if (Math.abs(target - this.master) < 0.002) this.master = target;
    // « Noir » seul, sans le curseur général (qui règle le mur) : c'est lui qui éteint aussi l'écran retour.
    const lit = isDark(live, this.outId) ? 0 : 1;
    this.light += (lit - this.light) * Math.min(1, dt * 10);
    if (Math.abs(lit - this.light) < 0.002) this.light = lit;
  }

  /** Passe tout de suite à l'état allumé / éteint de cette sortie (onglet Outputs : un seul moteur pour toutes les vignettes, pas de fondu). */
  snapLight() { const d = isDark(this.live, this.outId); this.light = d ? 0 : 1; this.master = d ? 0 : (this.show.master?.opacity ?? 1); }
  /** Aperçu de la régie : image reçue de la fenêtre de sortie (mirror.js), dessinée à la place de notre propre composition. */
  mirrorOn(pnow = performance.now()) { return !!this.mirror && pnow - this.mirror.at < MIRROR_FRESH; }
  /** Sortie : la composition en petit dans le coin haut-gauche du canvas, pour en faire une copie (mirror.js). */
  smallComp(w, h) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, this.canvas.height - h, w, h); gl.disable(gl.BLEND);
    const b = this.use('blit'); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.compT.tex); gl.uniform1i(b.u.u_tex, 0); gl.uniform1f(b.u.u_mul, 1); gl.uniform1f(b.u.u_alpha, 1);
    this.quad();
  }
  drawMirror(pnow) {
    const m = this.mirror, gl = this.gl;
    if (!this.mirrorOn(pnow) || this.ownView) return;
    this.mirrorT ||= this.newTex();
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.mirrorT);
    if (m.img) { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, m.img); m.img.close(); m.img = null; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.compT.fbo); gl.viewport(0, 0, this.cw, this.ch); gl.disable(gl.BLEND);
    const b = this.use('blit'); gl.uniform1i(b.u.u_tex, 0); gl.uniform1f(b.u.u_mul, 1); gl.uniform1f(b.u.u_alpha, 1);
    this.quad();
  }

  /** Mire de réglage : grille + nom et cadre de chaque zone, dessinée à la place de la composition. */
  mireTex() {
    const { show } = this, m = this.mire, W = this.cw, H = this.ch;
    const sig = W + 'x' + H + JSON.stringify(show.slices.map(z => [z.name, z.on, z.src, z.shape, z.poly, z.extra, z.quad])) + show.comp.w;   // z.src inclut rot
    if (sig === m.sig) return m.tex;
    m.sig = sig;
    const cv = m.cv, ctx = cv.getContext('2d'), k = W / show.comp.w;
    cv.width = W; cv.height = H;
    ctx.fillStyle = '#101014'; ctx.fillRect(0, 0, W, H);
    const step = Math.max(8, Math.round(100 * k));
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.28)';
    ctx.beginPath();
    for (let x = 0; x <= W; x += step) { ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); }
    for (let y = 0; y <= H; y += step) { ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); }
    ctx.stroke();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(2, 3 * k);
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(W, H); ctx.moveTo(W, 0); ctx.lineTo(0, H); ctx.stroke();
    ctx.beginPath(); ctx.arc(W / 2, H / 2, Math.min(W, H) * 0.3, 0, 7); ctx.stroke();
    const bars = ['#ffffff', '#ffe600', '#00e5ff', '#00d44a', '#ff3bd4', '#ff2a2a', '#2a55ff'];
    bars.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(W * (0.25 + i * 0.5 / bars.length), H * 0.46, W * 0.5 / bars.length + 1, H * 0.08); });
    const cols = ['#ffb300', '#00c2ff', '#ff4d6d', '#5ad65a', '#c77dff', '#ff8c42', '#f5f5f5'];
    show.slices.forEach((z, i) => {
      if (!z.on) return;
      const x = z.src.x * k, y = z.src.y * k, w = z.src.w * k, h = z.src.h * k, c = cols[i % cols.length];
      ctx.save();
      const zq = zoneQuad(z);
      if (z.src.rot && !zq) { ctx.translate(x + w / 2, y + h / 2); ctx.rotate(z.src.rot * Math.PI / 180); ctx.translate(-(x + w / 2), -(y + h / 2)); }
      for (const g of shapeGroups(z)) {
        ctx.beginPath();
        g.forEach(([u, v], j) => { const pt = zq ? zonePoint(z, u, v).map(t => t * k) : [x + u * w, y + v * h]; ctx[j ? 'lineTo' : 'moveTo'](pt[0], pt[1]); });
        ctx.closePath();
        ctx.globalAlpha = 0.16; ctx.fillStyle = c; ctx.fill(); ctx.globalAlpha = 1;
        ctx.strokeStyle = c; ctx.lineWidth = Math.max(2, 6 * k); ctx.stroke();
      }
      const fs = Math.max(10, Math.min(w / 8, h / 4));
      ctx.fillStyle = c; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = `700 ${fs}px "Helvetica Neue", Arial, sans-serif`;
      ctx.fillText((i + 1) + ' · ' + z.name, x + w / 2, y + h / 2 - fs * 0.35, w * 0.94);
      ctx.font = `400 ${fs * 0.45}px "Helvetica Neue", Arial, sans-serif`;
      ctx.fillText(Math.round(z.src.w) + ' × ' + Math.round(z.src.h) + ' px' + (z.src.rot ? ' · ' + z.src.rot + '°' : ''), x + w / 2, y + h / 2 + fs * 0.55, w * 0.94);
      ctx.restore();
    });
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, m.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    return m.tex;
  }

  /** Dessine dans le canvas (coin bas-gauche, w×h px) la vue 'comp', la vue 'output' (mapping appliqué) ou 'zone' (une zone en plein cadre).
   *  opts.fit : garde les proportions (bandes noires) — sorties secondaires qui remplissent un écran quelconque ; opts.zone : la zone pour 'zone'. */
  present(view, w, h, opts = {}) {
    if (!this.show || this.lost || !this.compT) return;
    const gl = this.gl, { show, live } = this;
    const test = !!live.test, tex = test ? this.mireTex() : this.compT.tex, mul = test ? 1 : this.master;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, w, h);
    gl.disable(gl.BLEND); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
    if (view === 'zone' && opts.zone) {                 // une zone de la composition, en plein cadre (retour conférenciers…)
      const z = opts.zone, ar = z.src.w / Math.max(1, z.src.h), k = Math.min(w / z.src.w, h / z.src.h);
      const vw = Math.max(1, Math.round(opts.fit === false ? w : Math.min(w, Math.round(h * ar)))), vh = Math.max(1, Math.round(opts.fit === false ? h : Math.min(h, Math.round(w / ar))));
      const vx = Math.floor((w - vw) / 2), vy = Math.floor((h - vh) / 2); void k;
      gl.viewport(vx, vy, vw, vh); gl.scissor(vx, vy, vw, vh);
      const p = this.use('map'), u = p.u, { comp } = show, m = sliceMatrix({ dst: fullQuad(vw, vh) }, vw, vh), mask = this.maskTex(z);
      gl.uniform1i(u.u_tex, 0); gl.uniform1f(u.u_mul, mul);
      gl.uniform3f(u.u_h0, m[0], m[1], m[2]); gl.uniform3f(u.u_h1, m[3], m[4], m[5]); gl.uniform3f(u.u_h2, m[6], m[7], m[8]);
      gl.uniform4f(u.u_src, z.src.x / comp.w, z.src.y / comp.h, z.src.w / comp.w, z.src.h / comp.h);
      gl.uniform2f(u.u_res, comp.w, comp.h); gl.uniform1f(u.u_rot, (+z.src.rot || 0) * Math.PI / 180);
      gl.uniform1i(u.u_shape, z.shape === 'libre' ? (mask ? 6 : 0) : (SHAPE_INDEX[z.shape] || 0));
      this.bindMask(u, mask); this.srcQuad(u, z);
      this.quad();
      gl.disable(gl.SCISSOR_TEST); return;
    }
    if (view === 'comp' && opts.fit) {                 // toute la composition, proportions gardées, centrée
      const ar = show.comp.w / show.comp.h, vw = Math.min(w, Math.round(h * ar)), vh = Math.min(h, Math.round(w / ar)), vx = Math.floor((w - vw) / 2), vy = Math.floor((h - vh) / 2);
      gl.viewport(vx, vy, vw, vh); gl.scissor(vx, vy, vw, vh);
    }
    if (view === 'comp' || !show.customOut) {          // sortie verrouillée : identique à la composition
      const b = this.use('blit');
      gl.uniform1i(b.u.u_tex, 0); gl.uniform1f(b.u.u_mul, mul); gl.uniform1f(b.u.u_alpha, 1);
      this.quad();
    } else {
      const p = this.use('map'), u = p.u, { comp, output } = show;
      gl.uniform1i(u.u_tex, 0); gl.uniform1f(u.u_mul, mul);
      for (const z of show.slices) {
        if (!z.on) continue;
        const m = sliceMatrix(z, output.w, output.h);
        if (!m) continue;
        gl.uniform3f(u.u_h0, m[0], m[1], m[2]); gl.uniform3f(u.u_h1, m[3], m[4], m[5]); gl.uniform3f(u.u_h2, m[6], m[7], m[8]);
        gl.uniform4f(u.u_src, z.src.x / comp.w, z.src.y / comp.h, z.src.w / comp.w, z.src.h / comp.h);
        gl.uniform2f(u.u_res, comp.w, comp.h); gl.uniform1f(u.u_rot, (+z.src.rot || 0) * Math.PI / 180);
        const mask = this.maskTex(z);
        gl.uniform1i(u.u_shape, z.shape === 'libre' ? (mask ? 6 : 0) : (SHAPE_INDEX[z.shape] || 0));
        this.bindMask(u, mask); this.srcQuad(u, z);
        this.quad();
      }
    }
    gl.disable(gl.SCISSOR_TEST);
  }

  /** Écran retour (sortie en mode « retour ») : quels clips montrer. Le visuel = le clip marqué « retour » lancé en dernier à la
   *  sortie (PowerPoint, affiche, vidéo…), sinon l'affiche de repos de cette sortie ; le chrono = l'horloge ou le compte à rebours
   *  marqué « retour » lancé en dernier. Ne dépend ni des zones ni des calques : le conférencier voit le fichier en entier. */
  retourPick(o) {
    const { show } = this;
    let main = null, timer = null;
    for (const layer of this.layers()) {
      const rt = this.rt[layer.id], id = rt?.cur?.clipId, c = id && show.clips[id];
      if (!c?.retour) continue;
      const t0 = +rt.t0 || 0, at = +rt.at || t0, A = this.live.layers?.[layer.id], pausedAt = A?.clipId === id ? +A.pausedAt || 0 : this.sources.get(rt.cur.sid)?.src.pausedAt || 0;
      if (isTimerClip(c)) { if (!timer || at >= timer.at) timer = { id, t0, at, pausedAt }; }
      else if (!main || at >= main.at) main = { id, t0, at, pausedAt, sid: rt.cur.sid };
    }
    return { main: main?.id || null, mainSid: main?.sid || null, mainT0: main?.t0 || 0, mainPaused: main?.pausedAt || 0, timer: timer || null };
  }
  /** Affiche de repos d'un écran retour : un fichier de la médiathèque, joué par une source à part (il n'est pas dans la grille). */
  retourIdle(o, now) {
    const f = o.idle;
    if (!f?.src) return null;
    const id = 'retour-idle:' + o.id, sig = f.type + '|' + f.src;
    let c = this.idleClips?.[id];
    if (!c || c.sig !== sig) {
      c = Object.assign(newClip(f.type === 'video' ? 'video' : 'image', { src: f.src, name: f.name || '', fit: 'contain' }), { id, sig });
      if (c.type === 'video') { c.volume = 0; c.hold = false; }
      (this.idleClips ||= {})[id] = c;
    }
    const had = this.sources.get(id), e = this.source(id, now, c);
    if (e && e !== had) e.src.start(now);                                     // une vidéo de repos démarre (et boucle) dès qu'elle paraît
    return e ? { e, clip: c } : null;
  }
  /** Dessine un écran retour (w×h px, coin bas-gauche du canvas) : le visuel entier, proportions gardées, puis le chrono à la place
   *  choisie (o.timer = {x, y, w, h}, fractions de l'écran, depuis le haut à gauche). À appeler après frame(). */
  presentRetour(w, h, o) {
    if (!this.show || this.lost || !this.compT) return;
    const gl = this.gl, { show, live } = this, now = Date.now();
    if (live.test) return this.present('comp', w, h, { fit: true });         // mire : comme les autres sorties
    const env = { beat: (now - (live.beat0 || 0)) / 60000 * (show.bpm || 120), audio: this.audio };
    const pick = this.retourPick(o);
    // Un diaporama ou un effet se dessine dans son propre tampon : il faut rendre l'écran ensuite, sinon tout le retour reste noir.
    const refresh = (e, tw, th) => { gl.disable(gl.SCISSOR_TEST); e.src.update(now, env, tw, th); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.disable(gl.BLEND); gl.enable(gl.SCISSOR_TEST); };
    const ready = (x, clipObj, clip) => {
      const e = clipObj ? clipObj.e : this.sourceOf(x, clip, now);
      if (e && e.stamp !== this.stamp) { e.stamp = this.stamp; if (!clipObj) { e.src.pausedAt = pick.mainPaused; e.src.covered = false; } refresh(e, w, h); }   // plein écran ici : jamais « cachée »
      return e?.src.ready && e.src.w ? e : null;
    };
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, w, h);
    gl.disable(gl.BLEND); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    const box = (x, y, bw, bh) => { gl.viewport(x, y, bw, bh); gl.scissor(x, y, bw, bh); };
    // Le clip tel quel (sans zone, sans effet, sans cadrage de la composition) mais avec son rognage (barre de titre d'un PowerPoint…).
    const plain = c => ({ ...c, fit: 'stretch', scale: 1, x: 0, y: 0, rot: 0 });
    const aspect = (e, c) => (e.src.w * (1 - (+c.cropL || 0) - (+c.cropR || 0))) / Math.max(1, e.src.h * (1 - (+c.cropT || 0) - (+c.cropB || 0))) || 16 / 9;
    // Contenu dans un cadre (bx, by en px depuis le bas à gauche). fill = le « Remplissage » du clip : 'contain' (entier, bandes
    // noires), 'stretch' (étiré sur tout le cadre) ou 'cover' (tout le cadre, bords rognés) — le retour suit le réglage du clip.
    const fitIn = (e, c, bx, by, bw, bh, fill = 'contain') => {
      const a = aspect(e, c);
      if (fill === 'stretch') { box(bx, by, bw, bh); return this.drawSource(e, plain(c), 1, NO_FX, env, null); }
      if (fill === 'cover') {
        const A = bw / Math.max(1, bh); let cl = +c.cropL || 0, cr = +c.cropR || 0, ct = +c.cropT || 0, cb = +c.cropB || 0;
        if (a > A) { const x = (1 - cl - cr) * (1 - A / a) / 2; cl += x; cr += x; }          // plus large que l'écran : on rogne les côtés
        else if (a < A) { const y = (1 - ct - cb) * (1 - a / A) / 2; ct += y; cb += y; }     // plus haut : on rogne en haut et en bas
        box(bx, by, bw, bh); return this.drawSource(e, { ...plain(c), cropL: cl, cropR: cr, cropT: ct, cropB: cb }, 1, NO_FX, env, null);
      }
      let vw = bw, vh = Math.round(bw / a);
      if (vh > bh) { vh = bh; vw = Math.round(bh * a); }
      box(bx + Math.floor((bw - vw) / 2), by + Math.floor((bh - vh) / 2), Math.max(1, vw), Math.max(1, vh));
      this.drawSource(e, plain(c), 1, NO_FX, env, null);
    };
    let main = pick.main && ready({ sid: pick.mainSid, clipId: pick.main, t0: pick.mainT0 }, null, show.clips[pick.main]), mainClip = main && show.clips[pick.main];
    let fill = mainClip && (mainClip.fit === 'stretch' || mainClip.fit === 'cover') ? mainClip.fit : 'contain';
    if (!main) { const idle = this.retourIdle(o, now); if (idle && ready(null, idle)) { main = idle.e; mainClip = idle.clip; fill = o.idleFit || 'stretch'; } }   // affiche de repos : son propre remplissage
    if (main) fitIn(main, mainClip, 0, 0, w, h, fill);
    const tc = pick.timer && show.clips[pick.timer.id];
    if (tc) {
      // Le chrono a son propre dessin, à la taille de son cadre : sur le mur il est dessiné à la taille de sa zone (il serait minuscule
      // dans le cadre). Même départ et même pause que celui de la sortie : il affiche exactement le même temps.
      const p = o.timer || RETOUR_TIMER, bw = Math.max(8, Math.round(p.w * w)), bh = Math.max(8, Math.round(p.h * h));
      const copy = { ...tc, id: 'retour-timer:' + o.id, size: 84, align: 'center', valign: 'middle', scroll: false };
      const e = this.source(copy.id, now, copy);
      if (e) {
        if (e.retourT0 !== pick.timer.t0) { e.retourT0 = pick.timer.t0; e.src.start(pick.timer.t0); }
        e.src.pausedAt = pick.timer.pausedAt;
        e.stamp = this.stamp; refresh(e, bw, bh);
        if (e.src.ready || e.src.w) {
          gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          fitIn(e, copy, Math.round(p.x * w), h - Math.round(p.y * h) - bh, bw, bh);
          gl.disable(gl.BLEND);
        }
      }
    }
    if (this.light < 1) {                                                  // « Noir » : visuel et chrono s'éteignent ensemble (le chrono continue de compter)
      box(0, 0, w, h);
      gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendColor(this.light, this.light, this.light, 1); gl.blendFunc(gl.ZERO, gl.CONSTANT_COLOR);
      this.use('blit'); this.quad(); gl.disable(gl.BLEND);
    }
    gl.disable(gl.SCISSOR_TEST);
  }

  /** Libère toutes les sources (vidéos, caméra) : l'aperçu de préparation quand on le ferme. */
  reset() { for (const e of this.sources.values()) e.src.dispose(); this.sources.clear(); this.rt = {}; }

  /** Clip en cours sur un calque + progression de la vidéo (pour l'affichage de la régie). */
  progress(layerId) {
    const rt = this.rt[layerId], e = rt?.cur && this.sources.get(rt.cur.sid || rt.cur.clipId);
    return e?.src.progress ? e.src.progress() : null;
  }
}
