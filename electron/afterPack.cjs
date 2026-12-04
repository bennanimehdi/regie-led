// Après l'empaquetage :
//  - tous systèmes : le convertisseur vidéo (Resources/ffmpeg, préparé par beforePack.cjs) doit être là ;
//  - macOS : il doit être de la bonne architecture (un binaire Apple Silicon dans l'app Intel ne se lancerait pas), puis
//    signature « ad hoc » (sans certificat Apple) du convertisseur et de l'application. Sans elle, les Mac Apple Silicon refusent
//    de lancer l'application.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const ARCH = { 1: 'x86_64', 3: 'arm64' };
exports.default = async ({ appOutDir, packager, electronPlatformName, arch }) => {
  const res = electronPlatformName === 'darwin' ? path.join(appOutDir, packager.appInfo.productFilename + '.app', 'Contents', 'Resources') : path.join(appOutDir, 'resources');
  const ff = path.join(res, 'ffmpeg', 'ffmpeg' + (electronPlatformName === 'win32' ? '.exe' : ''));
  if (!fs.existsSync(ff)) throw new Error('Convertisseur vidéo absent de l\'application : ' + ff);
  if (electronPlatformName !== 'darwin') return;
  const archs = execFileSync('lipo', ['-archs', ff]).toString().trim();
  if (ARCH[arch] && !archs.split(/\s+/).includes(ARCH[arch])) throw new Error(`Convertisseur vidéo de la mauvaise architecture (${archs}) pour l'application ${ARCH[arch]}`);
  execFileSync('codesign', ['--force', '--sign', '-', ff], { stdio: 'inherit' });
  const app = path.join(appOutDir, packager.appInfo.productFilename + '.app');
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  console.log(`  • convertisseur vidéo ${archs} vérifié ; signature ad hoc appliquée à ` + path.basename(app));
};
