/* Régie LED — écrire un fichier sans jamais laisser une moitié : fichier provisoire à part, vraiment sur le disque, puis mis en place d'un coup.
 * Un plantage ou une coupure de courant laisse l'ancien fichier entier. */
import fsp from 'node:fs/promises';
import fs from 'node:fs';
let n = 0;
const provisoire = file => `${file}.${process.pid}-${++n}.tmp`;
const TENU = ['EPERM', 'EBUSY', 'EACCES'];
/** Renommer en insistant : sous Windows, l'antivirus ou OneDrive tiennent parfois un fichier un instant. */
export async function renameSafe(from, to) {
  for (let i = 0; ; i++) {
    try { return await fsp.rename(from, to); }
    catch (e) { if (i >= 5 || !TENU.includes(e.code)) throw e; await new Promise(r => setTimeout(r, 60 * (i + 1))); }
  }
}
/** Remplace un dossier entier. L'ancien est gardé de côté (`aside`) jusqu'à ce que le nouveau soit en place, et remis si cela échoue. */
export async function replaceDir(fresh, dir, aside) {
  const old = fs.existsSync(dir);
  if (old) { await fsp.rm(aside, { recursive: true, force: true }); await renameSafe(dir, aside); }
  try { await renameSafe(fresh, dir); } catch (e) { if (old) await renameSafe(aside, dir); throw e; }
  if (old) await fsp.rm(aside, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
}
export async function writeSafe(file, body, opts = {}) {
  const tmp = provisoire(file);
  try {
    const fh = await fsp.open(tmp, 'w', opts.mode);
    try { await fh.writeFile(body); await fh.sync(); } finally { await fh.close(); }
    await renameSafe(tmp, file);
  } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
}
export function writeSafeSync(file, body) {
  const tmp = provisoire(file);
  try { const fd = fs.openSync(tmp, 'w'); try { fs.writeFileSync(fd, body); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, file); return; }
      catch (e) { if (i >= 5 || !TENU.includes(e.code)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30 * (i + 1)); }
    }
  }
  catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}
/** Une action à la fois, dans l'ordre des demandes. */
export function createQueue() { let last = Promise.resolve(); return fn => { const p = last.then(fn, fn); last = p.catch(() => {}); return p; }; }
