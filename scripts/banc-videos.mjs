/* global process, console */
/* Vidéos des bancs d'essai (banc.mjs, banc-sorties.mjs), gardées dans le dossier temporaire de l'ordinateur. */
import { createRequire } from 'node:module'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
const need = createRequire(import.meta.url);
export const S = path.join(os.tmpdir(), 'regie-led-banc'), V = path.join(S, 'v4k');
/** Les vidéos (≈ 3,5 Go, quelques minutes la première fois) : mire animée + grain, carré central d'une couleur propre à chacune. */
export function videos() {
  fs.mkdirSync(V, { recursive: true });
  const mac = process.platform === 'darwin', h264 = mac ? ['h264_videotoolbox'] : ['libx264', '-preset', 'ultrafast'], hevc = mac ? ['hevc_videotoolbox', '-tag:v', 'hvc1'] : ['libx265', '-preset', 'ultrafast', '-tag:v', 'hvc1'];
  const kinds = [...Array(12).fill(['h264_60', h264, 60, '70M']), ...Array(6).fill(['h264_30', h264, 30, '120M']), ...Array(9).fill(['hevc_60', hevc, 60, '50M']), ...Array(3).fill(['vp9_30', ['libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1'], 30, '40M'])];
  const L = [40, 92, 154, 216], colors = [40, 128, 216].flatMap(r => L.flatMap(g => [40, 128, 216].map(b => [r, g, b]))).filter(c => Math.max(...c) - Math.min(...c) > 60).slice(0, 30);
  return kinds.map(([kind, enc, fps, rate], i) => {
    const file = `${String(i + 1).padStart(2, '0')}-${kind}.mp4`, out = path.join(V, file), color = colors[i % colors.length];
    if (!fs.existsSync(out)) {
      console.log('fabrique', file);
      execFileSync(need('ffmpeg-static'), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=3840x2160:rate=${fps}`, '-f', 'lavfi', '-i', `sine=frequency=${200 + i * 40}`, '-t', String(kind === 'vp9_30' ? 4 : [8, 11, 14][i % 3]),
        '-vf', `hue=h=${i * 12}:s=1.2,noise=alls=22:allf=t,drawbox=x=iw*0.3:y=ih*0.3:w=iw*0.4:h=ih*0.4:color=0x${color.map(x => x.toString(16).padStart(2, '0')).join('')}:t=fill,format=yuv420p`,
        '-c:v', ...enc, '-b:v', rate, '-g', String(fps), '-c:a', 'aac', '-movflags', '+faststart', out + '.tmp.mp4']);
      fs.renameSync(out + '.tmp.mp4', out);
    }
    return { file, color };
  });
}
