// 실기기 측정 키트 빌드: audience-sdk 소스를 그대로 한 파일 HTML에 넣는다(외부 요청 없음, 합성음 전용).
// 사용: node device-kit/build.mjs  →  device-kit/dist/index.html
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const sdk = join(here, '..', 'audience-sdk', 'src');
const strip = (src) => src.replace(/^import .*$/gm, '').replace(/^export \{[^}]*\} from .*$/gm, '').replace(/^export (const|function|async function|class|let) /gm, '$1 ');
const bundle = ['meter.mjs', 'batcher.mjs', 'adapter-html-audio.mjs']
  .map((f) => `// ---- audience-sdk/src/${f}\n${strip(readFileSync(join(sdk, f), 'utf8'))}`).join('\n');
const page = readFileSync(join(here, 'page.html'), 'utf8');
if (!page.includes('/*__SDK__*/')) throw new Error('placeholder missing');
const out = page.replace('/*__SDK__*/', () => bundle);
mkdirSync(join(here, 'dist'), { recursive: true });
writeFileSync(join(here, 'dist', 'index.html'), out);
console.log(`device-kit/dist/index.html ${(out.length / 1024).toFixed(1)} KiB`);
