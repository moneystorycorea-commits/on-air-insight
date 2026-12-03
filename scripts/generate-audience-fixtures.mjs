// 가상(DEMO) 재생 fixture 생성기. 실제 방송사·채널·사용자와 무관한 demo_ id만 쓴다.
// 실제 SDK 측정기(audience-sdk)를 가짜 시계로 돌려 배치를 만들고, 정답(ground truth)을 함께 낸다.
//   node scripts/generate-audience-fixtures.mjs [--seed 7] [--sessions 120] [--hours 6] [--out fixtures.json]
import fs from 'node:fs';
import { createMeter } from '../audience-sdk/src/meter.mjs';
import { buildBatches } from '../audience-sdk/src/batcher.mjs';

export const DEMO_CHANNELS = ['demo_a', 'demo_b', 'demo_c'];

export function prng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function generate({ seed = 7, sessions = 120, hours = 6, startMs = Date.UTC(2026, 11, 1, 0, 0, 0), platform = 'pwa' } = {}) {
  const rnd = prng(seed);
  let uuidN = 0;
  const uuid = () => { uuidN += 1; const h = (uuidN * 2654435761 >>> 0).toString(16).padStart(8, '0'); return `${h}-0000-4000-8000-${String(uuidN).padStart(12, '0')}`; };
  const batches = [];
  const truth = new Map(); // minute|channel -> played_ms (측정기가 낸 값의 합 = 수집기가 받아야 할 정답)
  for (let s = 0; s < sessions; s += 1) {
    const c = { wall: startMs + Math.floor(rnd() * hours * 3600_000), mono: 1000 };
    const meter = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
    let media = 0;
    const segments = 1 + Math.floor(rnd() * 3);
    for (let g = 0; g < segments; g += 1) {
      const ch = DEMO_CHANNELS[Math.floor(rnd() * DEMO_CHANNELS.length)];
      meter.attempt(ch);
      const startDelay = 300 + Math.floor(rnd() * 2000); c.wall += startDelay; c.mono += startDelay; // 시작 지연(버퍼링)
      if (rnd() < 0.05) { meter.stop(); continue; } // 시작 실패
      meter.progress(media);
      const playMs = Math.floor((2 + rnd() * 45) * 60_000);
      for (let t = 0; t < playMs; t += 250) {
        c.wall += 250; c.mono += 250;
        if (rnd() < 0.0005) { meter.buffering(); const b = 500 + Math.floor(rnd() * 4000); c.wall += b; c.mono += b; }
        media += 0.25; meter.progress(media);
      }
    }
    meter.stop();
    const rows = meter.drain({ final: true });
    for (const r of rows) truth.set(`${r.minute}|${r.channel}`, (truth.get(`${r.minute}|${r.channel}`) || 0) + r.played_ms);
    batches.push(...buildBatches(rows, { sourceId: 'demo_partner', platform, uuid }));
  }
  return { meta: { demo: true, banner: 'DEMO / 가상 데이터', seed, sessions, hours, startMs }, batches, truth: Object.fromEntries(truth) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (x.startsWith('--') ? [...a, [x.slice(2), arr[i + 1]]] : a), []));
  const out = generate({ seed: Number(args.seed || 7), sessions: Number(args.sessions || 120), hours: Number(args.hours || 6) });
  const text = JSON.stringify(out);
  if (args.out) fs.writeFileSync(args.out, text); else process.stdout.write(`${text}\n`);
  console.error(`batches=${out.batches.length} truth_cells=${Object.keys(out.truth).length}`);
}
