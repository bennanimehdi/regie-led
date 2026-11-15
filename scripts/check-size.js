/* Gate « Taille » : l'application empaquetée (dist/…, après `npm run package:dir`) ne doit pas dépasser son budget.
 * Budgets en Mo dans ci/budgets.json, par système. Les relever volontairement (dans une PR qui explique pourquoi). */
import fs from 'node:fs';
import path from 'node:path';

const budgets = JSON.parse(fs.readFileSync('ci/budgets.json', 'utf8'));
const os = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : null;
if (!os) { console.log('Taille : pas de budget pour ce système.'); process.exit(0); }

const dirs = fs.existsSync('dist') ? fs.readdirSync('dist').filter(d => (os === 'mac' ? /^mac/ : /^win-unpacked$/).test(d)) : [];
if (!dirs.length) { console.error('✖ Aucune application empaquetée dans dist/ (lancer npm run package:dir).'); process.exit(1); }

const size = dir => fs.readdirSync(dir, { withFileTypes: true }).reduce((s, e) => {
  const p = path.join(dir, e.name);
  if (e.isSymbolicLink()) return s;
  return s + (e.isDirectory() ? size(p) : fs.statSync(p).size);
}, 0);

let failed = false;
for (const d of dirs) {
  const mb = size(path.join('dist', d)) / 1024 / 1024, max = budgets[os];
  const line = `${d} : ${mb.toFixed(1)} Mo (budget ${max} Mo)`;
  if (mb > max) { failed = true; console.error('✖ ' + line); } else console.log('✔ ' + line);
}
process.exit(failed ? 1 : 0);
