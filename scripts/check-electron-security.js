/* Gate « Sécurité Electron » :
 *  1. aucune fenêtre n'ouvre une brèche classique (Node dans la page, isolation coupée, sécurité web désactivée…) ;
 *  2. la version d'Electron fait partie des 3 versions majeures encore maintenues (correctifs de sécurité de Chromium).
 * Hors ligne (pas d'accès à releases.electronjs.org), le point 2 est signalé mais ne bloque pas : relancé en CI. */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const FORBIDDEN = [
  [/nodeIntegration\s*:\s*true/, 'nodeIntegration: true (la page aurait accès à Node)'],
  [/nodeIntegrationInSubFrames\s*:\s*true/, 'nodeIntegrationInSubFrames: true'],
  [/contextIsolation\s*:\s*false/, 'contextIsolation: false (le preload serait exposé à la page)'],
  [/webSecurity\s*:\s*false/, 'webSecurity: false'],
  [/allowRunningInsecureContent\s*:\s*true/, 'allowRunningInsecureContent: true'],
  [/sandbox\s*:\s*false/, 'sandbox: false'],
  [/experimentalFeatures\s*:\s*true/, 'experimentalFeatures: true'],
  [/enableBlinkFeatures/, 'enableBlinkFeatures'],
];

let failed = false;
for (const f of fs.readdirSync('electron')) {
  if (!/\.(c|m)?js$/.test(f)) continue;
  const src = fs.readFileSync(path.join('electron', f), 'utf8');
  for (const [re, label] of FORBIDDEN) if (re.test(src)) { failed = true; console.error(`✖ electron/${f} : ${label}`); }
  // Chaque BrowserWindow doit déclarer contextIsolation: true explicitement.
  const wins = src.match(/new BrowserWindow\(/g)?.length || 0;
  const iso = src.match(/contextIsolation\s*:\s*true/g)?.length || 0;
  if (wins > iso) console.warn(`⚠ electron/${f} : ${wins} fenêtres, ${iso} avec contextIsolation: true explicite (vérifier les autres)`);
}

const installed = require('electron/package.json').version;
const major = +installed.split('.')[0];
try {
  const r = await fetch('https://releases.electronjs.org/releases.json', { signal: AbortSignal.timeout(15000) });
  const stable = (await r.json()).map(x => x.version).filter(v => !v.includes('-'));
  const latest = Math.max(...stable.map(v => +v.split('.')[0]));
  if (major < latest - 2) { failed = true; console.error(`✖ Electron ${installed} n'est plus maintenu (versions maintenues : ${latest - 2} à ${latest}). Mettre à jour electron.`); }
  else console.log(`Electron ${installed} : maintenu (dernière majeure ${latest}).`);
} catch (e) {
  const msg = `Impossible de vérifier les versions maintenues d'Electron (${e.message}).`;
  if (process.env.CI) { failed = true; console.error('✖ ' + msg); } else console.warn('⚠ ' + msg);
}

if (!failed) console.log('Sécurité Electron : OK');
process.exit(failed ? 1 : 0);
