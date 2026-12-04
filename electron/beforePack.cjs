// Avant l'empaquetage de chaque système / architecture : prépare le convertisseur vidéo (ffmpeg, vidéos allégées) qui va dans
// Resources/ffmpeg de l'application. C'est le binaire de ffmpeg-static (installé pour la machine qui construit) ; pour une autre
// architecture (Mac Intel construit sur un Mac Apple Silicon), le binaire de cette architecture est téléchargé à part avec le
// propre script d'installation de ffmpeg-static. afterPack.cjs vérifie ensuite que le binaire est bien celui de la cible.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ARCH = { 0: 'ia32', 1: 'x64', 2: 'arm', 3: 'arm64' };
const OUT = path.join(__dirname, '..', 'build', 'ffmpeg-cible');

exports.default = async ({ arch, electronPlatformName }) => {
  const platform = electronPlatformName, a = ARCH[arch];
  const pkgDir = path.dirname(require.resolve('ffmpeg-static/package.json'));
  const exe = 'ffmpeg' + (platform === 'win32' ? '.exe' : '');
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  let src = path.join(pkgDir, exe);
  if (platform !== process.platform || a !== process.arch) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'regie-ffmpeg-'));
    for (const f of ['install.js', 'package.json', 'index.js']) fs.copyFileSync(path.join(pkgDir, f), path.join(tmp, f));
    console.log(`  • convertisseur vidéo pour ${platform}-${a} (autre que la machine de construction) : téléchargement`);
    execFileSync(process.execPath, [path.join(tmp, 'install.js')], {
      cwd: tmp, stdio: 'inherit',
      env: { ...process.env, npm_config_platform: platform, npm_config_arch: a, NODE_PATH: [path.join(pkgDir, 'node_modules'), path.join(pkgDir, '..')].join(path.delimiter) },
    });
    src = path.join(tmp, exe);
  }
  if (!fs.existsSync(src)) throw new Error(`Convertisseur vidéo introuvable pour ${platform}-${a} (${src})`);
  fs.copyFileSync(src, path.join(OUT, exe));
  fs.chmodSync(path.join(OUT, exe), 0o755);
  for (const f of ['ffmpeg.LICENSE', 'ffmpeg.README']) if (fs.existsSync(path.join(pkgDir, f))) fs.copyFileSync(path.join(pkgDir, f), path.join(OUT, f));
  console.log(`  • convertisseur vidéo ${platform}-${a} : ${Math.round(fs.statSync(path.join(OUT, exe)).size / 1e6)} Mo`);
};
