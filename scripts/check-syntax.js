/* Gate « Syntaxe » : node --check sur chaque fichier JavaScript du projet (hors dépendances et fichiers minifiés). */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const DIRS = ['js', 'electron', 'tests', 'scripts', 'e2e'];
const SKIP = new Set(['js/pdf.min.js', 'js/pdf.worker.min.js']);
const files = ['serve.js', 'optimise.js', 'fichiers.js', 'morceaux.js', 'diagnostic.js', 'remote.js', 'eslint.config.js', 'playwright.config.js'].filter(f => fs.existsSync(f));
for (const d of DIRS) if (fs.existsSync(d))
  for (const f of fs.readdirSync(d, { recursive: true })) {
    const rel = path.posix.join(d, String(f).split(path.sep).join('/'));
    if (/\.(c|m)?js$/.test(rel) && !SKIP.has(rel)) files.push(rel);
  }

let bad = 0;
for (const f of files) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
  catch (e) { bad++; console.error(`✖ ${f}\n${e.stderr}`); }
}
console.log(`${files.length - bad}/${files.length} fichiers sans erreur de syntaxe`);
process.exit(bad ? 1 : 0);
