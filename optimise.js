/* Régie LED — vidéos allégées (« optimisées ») pour la lecture en direct.
 *
 * Une vidéo bien plus grande que le mur (4K pour un mur de 1026×769…) ou dans un format lourd à lire (H.265, ProRes, VP9…)
 * est recopiée, en arrière-plan, en H.264 à la taille utile : jamais moins que du 1080p, jamais plus grande que l'original,
 * une image clé par seconde (bouclage et sauts sans accroc). L'ORIGINAL N'EST JAMAIS MODIFIÉ : la copie est rangée à part
 * (media/.optimise/<empreinte>-<L>x<H>.mp4) et la régie s'en sert à la place de l'original tant qu'elle suffit pour le mur.
 *
 * Sur un PC juste (HP, puce Intel), lire une 4K demande 4 fois plus de travail qu'une 1080p pour la même image sur le mur.
 *
 * Sécurité en événement : aucune conversion ne tourne pendant qu'une sortie est ouverte (pause() arrête aussi celle en cours,
 * qui reprendra plus tard depuis le début), le convertisseur tourne en priorité basse sur la moitié des cœurs, et le moindre
 * échec laisse simplement l'original en place. */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';

import { OPT_MIN_SIDE as MIN_SIDE, optTargetSize as targetSize, optCopyFits as copyFits } from './js/model.js';
export { MIN_SIDE, targetSize, copyFits };

/** Lit la description d'une vidéo dans la sortie d'erreur de `ffmpeg -i` : taille, codec, images/s, durée (s), son. */
export function parseProbe(text) {
  const t = String(text || '');
  const v = /Stream #\d+:\d+[^:\n]*: Video: (\w+)[^\n]*?, (\d{2,5})x(\d{2,5})/.exec(t);
  if (!v) return null;
  const line = t.slice(v.index, t.indexOf('\n', v.index) + 1 || undefined);
  const fps = /, ([\d.]+) fps/.exec(line) || /, ([\d.]+) tbr/.exec(line);
  const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(t);
  // Rotation (vidéo de téléphone) : la largeur affichée est la hauteur codée.
  const rot = /rotate\s*:\s*-?(90|270)/.test(t) || /rotation of -?(90|270)/.test(t);
  let w = +v[2], h = +v[3];
  if (rot) [w, h] = [h, w];
  return { codec: v[1].toLowerCase(), w, h, fps: fps ? +fps[1] : 0, dur: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0, audio: /Stream #\d+:\d+[^:\n]*: Audio:/.test(t) };
}

/** Arguments du convertisseur : H.264 8 bits, une image clé par seconde, son AAC si présent, lecture rapide (faststart). */
export function ffmpegArgs(src, out, size, info) {
  const fps = info?.fps > 0 && info.fps <= 120 ? info.fps : 30, gop = Math.max(1, Math.round(fps));
  return ['-hide_banner', '-nostdin', '-y', '-i', src,
    '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
    '-vf', `scale=${size.w}:${size.h}:flags=lanczos,format=yuv420p`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-profile:v', 'high',
    '-g', String(gop), '-keyint_min', String(gop), '-sc_threshold', '0',
    '-c:a', 'aac', '-b:a', '192k',
    '-threads', String(Math.max(1, Math.floor(os.cpus().length / 2))),
    '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', out];
}

/** File d'attente des conversions d'un dossier de médias. `ffmpeg` = chemin du convertisseur (null : fonction désactivée). */
/** Nom de fichier utilisable comme clé (jamais une propriété spéciale d'objet). */
const safeName = n => typeof n === 'string' && n !== '' && !['__proto__', 'constructor', 'prototype'].includes(n);

/** Tables des copies (sans prototype), refaites plutôt que modifiées par un nom venu de l'extérieur. */
const table = entries => Object.assign(Object.create(null), Object.fromEntries(entries));
const without = (t, name) => table(Object.entries(t).filter(([k]) => k !== name));
const renamed = (t, from, to) => Object.hasOwn(t, from) ? table(Object.entries(t).filter(([k]) => k !== to).map(([k, v]) => [k === from ? to : k, v])) : t;

export function createOptimiser({ ffmpeg, mediaDir, store, save, log = () => {} }) {
  const DIR = path.join(mediaDir, '.optimise'), PID = path.join(DIR, '.en-cours.pid');      // convertisseur en cours : retrouvé si l'application a été coupée net
  const jobs = new Map();          // nom → { state: 'attente' | 'examen' | 'conversion' | 'erreur', pct, error }
  const queue = [];                // noms en attente, dans l'ordre
  let comp = { w: 1920, h: 1080 }, paused = false, current = null, stopped = false, scanning = false;
  const ok = !!ffmpeg && fs.existsSync(ffmpeg);
  // Tables sans prototype : un nom de fichier comme « __proto__ » reste une simple clé.
  store.opt = Object.assign(Object.create(null), store.opt);   // nom → { hash, w, h, ow, oh, codec, file, skip, at }
  store.optSeen = Object.assign(Object.create(null), store.optSeen);
  // L'application se ferme (ou le serveur s'arrête) : le convertisseur ne doit pas lui survivre.
  process.once('exit', () => { try { current?.proc.kill(); } catch { /* déjà fini */ } });            // nom → { size, mtime, ow, oh, codec } : vidéos déjà examinées (pour signaler les lourdes)

  const run = (args, onOut) => new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    try { os.setPriority(p.pid, 10); } catch { /* priorité basse non permise : sans gravité */ }
    let err = '';
    const late = onOut ? null : setTimeout(() => p.kill(), 60000);      // lecture du format : quelques secondes ; bloquée, elle arrêterait toute la file
    p.stdout.on('data', c => onOut?.(String(c)));
    p.stderr.on('data', c => { err = (err + c).slice(-20000); });
    p.on('error', e => { clearTimeout(late); reject(e); });
    p.on('close', code => { clearTimeout(late); (code === 0 || code === 1 && !onOut ? resolve(err) : reject(Object.assign(new Error(`convertisseur : code ${code}`), { stderr: err, code }))); });
    if (onOut) { current = { proc: p }; if (p.pid) fs.writeFile(PID, `${p.pid}\n${path.basename(args.at(-1))}`, () => {}); }
  });
  const probe = file => run(['-hide_banner', '-nostdin', '-i', file]).then(parseProbe, e => parseProbe(e.stderr));

  async function examine(name) {
    const file = path.join(mediaDir, name);
    const info = await probe(file);
    if (!info) throw new Error('vidéo illisible par le convertisseur');
    return info;
  }

  /** Vidéo en cours de traitement : son nom suit un renommage ; `gone` = supprimée entre-temps. */
  let active = null;
  const still = () => {
    if (active.gone) throw new Error('vidéo supprimée');
    if (stopped || paused) throw new Error('arrêt demandé');            // sortie ouverte pendant l'examen : la conversion ne doit pas démarrer après coup
  };
  const track = o => { if (!active.gone) jobs.set(active.name, o); };
  async function work(hashOf) {
    const file = path.join(mediaDir, active.name);
    if (!fs.existsSync(file)) { store.opt = without(store.opt, active.name); jobs.delete(active.name); save(); return; }
    track({ state: 'examen', pct: 0 });
    const hash = await hashOf(active.name); still();
    const info = await examine(active.name); still();
    const size = targetSize(info, comp);
    if (!size) { store.opt[active.name] = { hash, ow: info.w, oh: info.h, codec: info.codec, skip: true, at: Date.now() }; jobs.delete(active.name); save(); return; }
    const prev = store.opt[active.name];
    if (prev && !prev.skip && prev.hash === hash && prev.w === size.w && prev.h === size.h && fs.existsSync(path.join(DIR, prev.file))) { jobs.delete(active.name); return; }
    await fsp.mkdir(DIR, { recursive: true });
    const base = `${hash.slice(0, 16)}-${size.w}x${size.h}.mp4`, tmp = path.join(DIR, '.en-cours-' + base);
    inWork = new Set([base, path.basename(tmp), path.basename(PID)]);        // tidy() ne doit pas y toucher
    still();
    track({ state: 'conversion', pct: 0, w: size.w, h: size.h });
    log('info', `Vidéo « ${active.name} » : copie allégée ${info.w}×${info.h} ${info.codec} → ${size.w}×${size.h} h264`);
    try {
      await run(ffmpegArgs(path.join(mediaDir, active.name), tmp, size, info), out => {
        const m = /out_time_(?:ms|us)=(\d+)/.exec(out), j = jobs.get(active?.name);
        if (m && j && info.dur > 0) j.pct = Math.min(99, Math.round(+m[1] / 1e6 / info.dur * 100));
      });
      if (active.gone) throw new Error('vidéo supprimée');
    } catch (e) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw e;
    } finally { current = null; fs.rm(PID, { force: true }, () => {}); }
    // La copie doit se relire, à la bonne taille (deuxième essai une demi-seconde plus tard : disque lent).
    const good = c => c && c.codec === 'h264' && Math.abs(c.w - size.w) <= 2 && Math.abs(c.h - size.h) <= 2;
    let check = await probe(tmp);
    if (!good(check)) { await new Promise(r => setTimeout(r, 500)); check = await probe(tmp); }
    if (!good(check) || active.gone) {
      const st = await fsp.stat(tmp).catch(() => null);
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw new Error(`la copie ne se relit pas correctement (${check ? `${check.codec} ${check.w}×${check.h}` : 'illisible'}, ${st ? Math.round(st.size / 1e3) + ' ko' : 'absente'})`);
    }
    await fsp.rename(tmp, path.join(DIR, base));
    const name = active.name;
    if (prev?.file && prev.file !== base && !Object.entries(store.opt).some(([n, e]) => n !== name && e.file === prev.file)) await fsp.rm(path.join(DIR, prev.file), { force: true }).catch(() => {});
    store.opt[name] = { hash, w: size.w, h: size.h, ow: info.w, oh: info.h, codec: info.codec, file: base, at: Date.now() };
    jobs.delete(name); save();
    log('info', `Vidéo « ${name} » : copie allégée prête (${base})`);
    if (!copyFits(store.opt[name], comp)) add(name);                    // mur agrandi pendant la conversion : une copie à la nouvelle taille
  }
  function add(name) {
    if (!ok || !safeName(name) || queue.includes(name) || jobs.get(name)?.state === 'conversion') return;
    queue.push(name); jobs.set(name, { state: 'attente', pct: 0 }); setTimeout(pump, 10);
  }

  let hashOf = async () => '';
  let inWork = new Set();                                            // fichiers de la conversion en cours (copie et fichier temporaire)
  async function pump() {
    if (!ok || paused || current || stopped || pump.busy) return;
    const name = queue.shift();
    if (!name) return;
    pump.busy = true; active = { name, gone: false };
    try { await work(hashOf); }
    catch (e) {
      const now = active.name;
      if (active.gone) jobs.delete(now);
      else if (paused || stopped || now !== name && !fs.existsSync(path.join(mediaDir, name))) { queue.unshift(now); jobs.set(now, { state: 'attente', pct: 0 }); }   // arrêtée par la pause (sortie ouverte), ou renommée en route : elle reprendra
      else { jobs.set(now, { state: 'erreur', pct: 0, error: String(e.message || e).slice(0, 200) }); log('warn', `Vidéo « ${now} » : copie allégée impossible (${String(e.stderr || e.message || e).trim().split('\n').slice(-2).join(' ').slice(0, 300)})`); }
    } finally { pump.busy = false; active = null; inWork = new Set(); }
    setTimeout(pump, 50);
  }

  /** L'application a été coupée net pendant une conversion : ce convertisseur-là tourne encore pour rien. Arrêté seulement si c'est bien lui
   *  (sa ligne de commande cite notre fichier provisoire) : son numéro peut avoir été repris par un autre programme. */
  async function killOrphan() {
    if (current) return;
    const [pid, file] = (await fsp.readFile(PID, 'utf8').catch(() => '')).split('\n');
    if (!(+pid > 1) || !file) return;
    const [cmd, args] = process.platform === 'win32'
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${+pid}').CommandLine`]] : ['ps', ['-o', 'command=', '-p', String(+pid)]];
    const line = await new Promise(r => execFile(cmd, args, { timeout: 15000, windowsHide: true }, (_e, out) => r(String(out || ''))));
    if (!current && line.includes(file)) { try { process.kill(+pid); log('warn', 'Convertisseur resté actif après un arrêt brutal : arrêté'); } catch { /* fini entre-temps */ } }
    if (!current) await fsp.rm(PID, { force: true }).catch(() => {});
  }

  return {
    available: ok,
    setHasher(fn) { hashOf = fn; },
    /** Taille du mur (composition du show ouvert) : décide de la taille des copies. Un mur agrandi : les copies trop petites
     *  sont refaites à partir des originaux. */
    setComp(c) {
      const w = Math.round(+c?.w || 0), h = Math.round(+c?.h || 0);
      if (!w || !h || (w === comp.w && h === comp.h)) return;
      comp = { w, h };
      for (const [name, e] of Object.entries(store.opt)) if (!e.skip && !copyFits(e, comp)) add(name);
      for (const [name, e] of Object.entries(store.opt)) if (e.skip && targetSize({ w: e.ow, h: e.oh, codec: e.codec }, comp)) add(name);
    },
    add,
    /** Pendant le show (une sortie ouverte) : rien ne tourne ; la conversion en cours est arrêtée et remise en file. */
    pause(on) {
      paused = !!on;
      if (paused && current?.proc) { try { current.proc.kill(); } catch { /* déjà finie */ } }
      if (!paused) setTimeout(pump, 10);
    },
    forget(name) {
      if (!safeName(name)) return;
      if (active?.name === name) { active.gone = true; try { current?.proc.kill(); } catch { /* déjà finie */ } }      // en cours : arrêtée, rien n'est rangé
      const e = store.opt[name]; store.opt = without(store.opt, name); store.optSeen = without(store.optSeen, name);
      jobs.delete(name); const i = queue.indexOf(name); if (i >= 0) queue.splice(i, 1);
      if (e?.file && !Object.values(store.opt).some(x => x.file === e.file)) fsp.rm(path.join(DIR, e.file), { force: true }).catch(() => {}); save();
    },
    rename(from, to) {
      if (!safeName(from) || !safeName(to)) return;
      store.opt = renamed(store.opt, from, to); store.optSeen = renamed(store.optSeen, from, to);
      save(); const i = queue.indexOf(from); if (i >= 0) queue[i] = to;
      if (jobs.has(from)) { jobs.set(to, jobs.get(from)); jobs.delete(from); }
      if (active?.name === from) active.name = to;                        // examen ou conversion en cours : la copie sera rangée sous le nouveau nom
    },
    /** Examine (sans convertir) les vidéos jamais vues, pour proposer d'alléger les lourdes déjà importées. Une à la fois,
     *  jamais pendant le show. */
    async scan(names, now = false) {
      while (now && scanning && !stopped) await new Promise(r => setTimeout(r, 100));
      if (!ok || scanning) return;
      scanning = true;
      try {
        for (const name of names) {
          if ((paused && !now) || stopped) break;
          const file = path.join(mediaDir, name);
          let st; try { st = await fsp.stat(file); } catch { continue; }
          const seen = store.optSeen[name];
          if (store.opt[name] || (seen && seen.size === st.size && seen.mtime === Math.round(st.mtimeMs))) continue;
          const info = await probe(file).catch(() => null);
          store.optSeen[name] = { size: st.size, mtime: Math.round(st.mtimeMs), ...(info ? { ow: info.w, oh: info.h, codec: info.codec } : { bad: true }) };
          save();
        }
      } finally { scanning = false; }
    },
    /** État pour la régie : copies prêtes, conversions en cours, vidéos lourdes jamais converties. */
    status() {
      const files = Object.create(null);
      for (const [name, e] of Object.entries(store.opt)) files[name] = e.skip ? { skip: true, ow: e.ow, oh: e.oh } : { url: '/media-opt/' + encodeURIComponent(e.file), w: e.w, h: e.h, ow: e.ow, oh: e.oh, codec: e.codec };
      for (const [name, j] of jobs) files[name] = { ...(files[name] || {}), job: j.state, pct: j.pct, ...(j.error ? { error: j.error } : {}) };
      const heavy = Object.entries(store.optSeen).filter(([n, e]) => !files[n] && !e.bad && fs.existsSync(path.join(mediaDir, n)) && targetSize({ w: e.ow, h: e.oh, codec: e.codec }, comp)).map(([n, e]) => ({ name: n, w: e.ow, h: e.oh, codec: e.codec }));
      return { available: ok, paused, comp, files, heavy };
    },
    /** Fichier d'une copie (adresse /media-opt/<nom>) : seulement une copie connue. */
    fileFor(base) { return Object.values(store.opt).some(e => e.file === base) ? path.join(DIR, base) : null; },
    /** Copies dont l'original a disparu, et fichiers de conversion interrompue : supprimés. */
    async tidy() {
      await killOrphan();
      for (const k of ['opt', 'optSeen']) for (const name of Object.keys(store[k])) if (!fs.existsSync(path.join(mediaDir, name))) delete store[k][name];
      save();
      const keep = new Set(Object.values(store.opt).map(e => e.file).filter(Boolean));
      for (const f of await fsp.readdir(DIR).catch(() => [])) if (!keep.has(f) && !inWork.has(f)) await fsp.rm(path.join(DIR, f), { force: true }).catch(() => {});
    },
    stop() { stopped = true; if (current?.proc) { try { current.proc.kill(); } catch { /* déjà finie */ } } },
  };
}
