// 합성 부하 측정 (로컬 workerd + D1, Miniflare). Cloudflare 계정·원격 D1·실데이터 없음.
//   node scripts/measure-load.mjs [--seconds 20] [--out docs/load-measurement.json]
// 1) 요청 1건당 D1 rows_written/rows_read (실제 수집 핸들러 경로, workerd D1의 meta 값)
// 2) scheduled merge 1회당 rows_written (late window 재합산 비용)
// 3) receipt 1건당 저장 바이트 (meta.size_after 차이)
// 4) 피크 요청률(재무모델 v4 피크 계수 4)에서 지연 p50/p95/p99, 오류율, workerd CPU ms/요청
// 5) 측정값을 재무모델 v4 A안 월 비용 산식에 넣어 가정값 결과와 비교 (DAU 1만/3만/10만)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(path.join(process.cwd(), 'noop.js'));
const { Miniflare } = req('miniflare');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : d; };
const SECONDS = Number(arg('--seconds', 20));
const OUT = arg('--out', null);

const ORIGIN = 'http://localhost:8790';
const CHANNELS = ['demo_a', 'demo_b', 'demo_c'];
const bindings = {
  DEMO_MODE: 'true', AUDIENCE_PARTNER_PORTAL_ENABLED: 'true', AUDIENCE_COLLECTION_ENABLED: 'true',
  AUDIENCE_RECEIPT_KEY: 'receipt-key-receipt-key-receipt-key-0001', AUDIENCE_SHARDS: '1',
  AUDIENCE_JWT_SECRET: 'local-load-secret-local-load-secret', AUDIENCE_JWT_ISS: 'demo-issuer', AUDIENCE_JWT_AUD: 'audience-demo',
  AUDIENCE_TENANTS: JSON.stringify({ demo_admin: { sources: ['demo_partner'], channels: CHANNELS } }),
  AUDIENCE_SOURCES: JSON.stringify({ demo_partner: { platforms: ['pwa', 'android', 'ios'], origins: [ORIGIN], channels: Object.fromEntries(CHANNELS.map((c) => [c, { collection: true, dashboard: true, rights_until: '2099-01-01' }])) } })
};
const mf = new Miniflare({
  modules: true, scriptPath: path.join(ROOT, 'audience-collector/worker/index.mjs'), modulesRoot: ROOT,
  compatibilityDate: '2025-09-01', d1Databases: ['AUDIENCE_DB_0'], bindings
});

async function migrate(db) {
  for (const f of ['0001_init.sql', '0002_reference.sql']) {
    const sql = fs.readFileSync(path.join(ROOT, 'audience-collector/migrations', f), 'utf8')
      .split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, '').trim()).filter(Boolean);
    for (const s of sql) await db.prepare(s).run();
  }
}

// D1 바인딩을 감싸 meta.rows_written/rows_read/size_after를 모은다(값은 workerd D1이 돌려준 그대로).
function metered(db) {
  const m = { written: 0, read: 0, size: 0, calls: 0 };
  const raw = new WeakMap();
  const add = (meta) => { if (!meta) return; m.written += meta.rows_written || 0; m.read += meta.rows_read || 0; if (meta.size_after) m.size = meta.size_after; m.calls += 1; };
  const wrap = (st) => {
    const p = {
      bind: (...a) => wrap(st.bind(...a)),
      run: async () => { const r = await st.run(); add(r.meta); return r; },
      all: async () => { const r = await st.all(); add(r.meta); return r; },
      first: async (col) => { const r = await st.all(); add(r.meta); const row = (r.results || [])[0]; return row === undefined ? null : col ? (row[col] ?? null) : row; },
      raw: (...a) => st.raw(...a)
    };
    raw.set(p, st);
    return p;
  };
  return {
    m,
    db: {
      prepare: (s) => wrap(db.prepare(s)),
      batch: async (stmts) => { const rs = await db.batch(stmts.map((s) => raw.get(s) || s)); for (const r of rs) add(r.meta); return rs; },
      exec: (s) => db.exec(s)
    }
  };
}

let seq = 0;
const uuid = () => crypto.randomUUID();
function body(nRows, now, { platform = 'pwa', channel } = {}) {
  seq += 1;
  const ch = channel || CHANNELS[seq % CHANNELS.length];
  const base = Math.floor(now / 60000) - 1 - (seq % 15);
  const rows = Array.from({ length: nRows }, (_, i) => ({ minute: (base - i) * 60, channel: ch, played_ms: 55000, muted_ms: 0, buffering_ms: 300, starts: i === 0 ? 1 : 0, attempts: i === 0 ? 1 : 0, qualified5: 0, stops: 0, idle_long_ms: 0, fs_hist: i === 0 ? [0, 1, 0, 0, 0, 0, 0, 0] : [0, 0, 0, 0, 0, 0, 0, 0] }));
  return { v: 3, source_id: 'demo_partner', batch_id: uuid(), platform, client: 'chrome', rows };
}
const post = (b) => new Request('http://collector.local/v3/collect', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify(b) });
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
const r2 = (x) => Math.round(x * 100) / 100;

function workerdTicks() {
  let t = 0;
  for (const pid of fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const comm = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'));
      if (!/workerd/.test(comm)) continue;
      const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      t += Number(f[11]) + Number(f[12]); // utime + stime (clock ticks)
    } catch (e) { /* 프로세스 종료 */ }
  }
  return t;
}
const TICK_MS = 1000 / 100; // Linux USER_HZ

const out = { measured_at: new Date().toISOString(), env: { node: process.version, miniflare: req('miniflare/package.json').version, cpus: (await import('node:os')).cpus().length }, notes: [] };
try {
  const rawDb = await mf.getD1Database('AUDIENCE_DB_0');
  await migrate(rawDb);
  const { default: worker, runScheduled } = await import(path.join(ROOT, 'audience-collector/worker/index.mjs'));

  // ---- 1) 요청 1건당 D1 행 수 (Node에서 핸들러 실행, D1은 workerd)
  const per = {};
  for (const n of [1, 2, 3]) {
    const { m, db } = metered(rawDb);
    const env = { ...bindings, AUDIENCE_DB_0: db };
    const N = 400;
    for (let i = 0; i < N; i += 1) {
      const res = await worker.fetch(post(body(n, Date.now())), env);
      if (res.status !== 200) throw new Error(`collect ${res.status} ${await res.text()}`);
    }
    per[n] = { written: r2(m.written / N), read: r2(m.read / N) };
  }
  // 중복 재전송 1건 비용
  {
    const { m, db } = metered(rawDb);
    const env = { ...bindings, AUDIENCE_DB_0: db };
    const b = body(2, Date.now());
    await worker.fetch(post(b), env);
    const w0 = m.written; const rd0 = m.read;
    const N = 200;
    for (let i = 0; i < N; i += 1) await worker.fetch(post(b), env);
    per.duplicate = { written: r2((m.written - w0) / N), read: r2((m.read - rd0) / N) };
  }
  const slopeW = (per[3].written - per[1].written) / 2;
  const slopeR = (per[3].read - per[1].read) / 2;
  out.d1_per_request = { ...per, per_batch_fixed_written: r2(per[1].written - slopeW), per_row_written: r2(slopeW), per_batch_fixed_read: r2(per[1].read - slopeR), per_row_read: r2(slopeR) };

  // ---- 3) receipt 저장 바이트: 같은 셀에 계속 쓰면 늘어나는 것은 receipt뿐
  {
    const { m, db } = metered(rawDb);
    const env = { ...bindings, AUDIENCE_DB_0: db };
    await worker.fetch(post(body(2, Date.now(), { channel: 'demo_a' })), env);
    const s0 = m.size; const N = 2000;
    for (let i = 0; i < N; i += 1) { seq = 0; await worker.fetch(post(body(2, Date.now(), { channel: 'demo_a' })), env); }
    out.storage = { receipt_bytes: Math.round((m.size - s0) / N), db_bytes_now: m.size };
  }

  // ---- 2) merge 1회 비용: late window(23h) 전체가 찬 테넌트에서 (a) 변화 없는 재실행 (b) 최근 15분만 바뀐 정상 회차
  {
    const PLATS = ['pwa', 'android', 'ios'];
    const nowMs = Date.now(); const nowMin = Math.floor(nowMs / 60000);
    const winMin = 23 * 60;
    const ins = 'INSERT OR IGNORE INTO minute_rollup (minute, source_id, platform, client, channel, played_ms, starts, attempts, batches, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 30000, 1, 1, 1, ?6)';
    let stmts = [];
    for (let m = nowMin - winMin; m < nowMin; m += 1) for (const pl of PLATS) for (const ch of CHANNELS) {
      stmts.push(rawDb.prepare(ins).bind(m * 60, 'demo_partner', pl, 'chrome', ch, nowMs));
      if (stmts.length === 500) { await rawDb.batch(stmts); stmts = []; }
    }
    if (stmts.length) await rawDb.batch(stmts);
    const cells = await rawDb.prepare('SELECT COUNT(*) n FROM minute_rollup WHERE minute >= ?1').bind((nowMin - winMin) * 60).first('n');
    const perMinute = PLATS.length * CHANNELS.length;
    const { m, db } = metered(rawDb);
    const env = { ...bindings, AUDIENCE_DB_0: db };
    const r1 = await runScheduled(env, nowMs); const w1 = m.written;
    await runScheduled(env, nowMs); const wNo = m.written - w1;
    await rawDb.prepare('UPDATE minute_rollup SET played_ms = played_ms + 1000, updated_at = ?2 WHERE minute >= ?1').bind((nowMin - 15) * 60, nowMs).run();
    const w2 = m.written; await runScheduled(env, nowMs); const w15 = m.written - w2;
    out.merge = { cron: '*/15 * * * *', window_minutes: winMin, cells_per_minute: perMinute, window_cells: cells, first_run_written: w1, minuteRows: r1.minuteRows, q15Rows: r1.q15Rows,
      rerun_no_change_written: wNo, run_last15_changed_written: w15, written_per_window_cell_steady: r2(w15 / cells) };
  }

  // ---- 4) 피크 요청률에서 지연·CPU (workerd 안에서 실행, HTTP 경로 전체)
  const send = (b) => mf.dispatchFetch('http://collector.local/v3/collect', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify(b) });
  for (let i = 0; i < 50; i += 1) await (await send(body(2, Date.now()))).arrayBuffer(); // 워밍업
  async function openLoop(rate, seconds) {
    const lat = []; let err = 0; const pending = [];
    const t0 = performance.now(); const c0 = workerdTicks();
    const total = Math.round(rate * seconds);
    for (let i = 0; i < total; i += 1) {
      const due = t0 + (i * 1000) / rate;
      const wait = due - performance.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const s = performance.now();
      pending.push(send(body(2, Date.now())).then(async (r) => { await r.arrayBuffer(); lat.push(performance.now() - s); if (r.status !== 200) err += 1; }).catch(() => { err += 1; }));
    }
    await Promise.all(pending);
    const wall = (performance.now() - t0) / 1000; const cpu = (workerdTicks() - c0) * TICK_MS;
    return { target_rps: r2(rate), achieved_rps: r2(total / wall), requests: total, errors: err, p50_ms: r2(pct(lat, 0.5)), p95_ms: r2(pct(lat, 0.95)), p99_ms: r2(pct(lat, 0.99)), workerd_cpu_ms_per_req: r2(cpu / total) };
  }
  async function closedLoop(conc, seconds) {
    let n = 0; let err = 0; const lat = []; const end = performance.now() + seconds * 1000; const c0 = workerdTicks(); const t0 = performance.now();
    await Promise.all(Array.from({ length: conc }, async () => {
      while (performance.now() < end) { const s = performance.now(); const r = await send(body(2, Date.now())); await r.arrayBuffer(); lat.push(performance.now() - s); n += 1; if (r.status !== 200) err += 1; }
    }));
    const wall = (performance.now() - t0) / 1000;
    return { concurrency: conc, max_rps: r2(n / wall), requests: n, errors: err, p95_ms: r2(pct(lat, 0.95)), workerd_cpu_ms_per_req: r2(((workerdTicks() - c0) * TICK_MS) / n) };
  }

  // 재무모델 v4 물량 (가정 시트 그대로)
  const A = { days: 30, playMin: 60, part: 0.7, measMin: 1, sendMin: 2, split: 1.15, retry: 1.05, peak: 4 };
  const vol = (dau) => { const L = dau * A.days * A.part * A.playMin / A.measMin * A.split; const B = dau * A.days * A.part * A.playMin / A.sendMin * A.split; const T = B * A.retry; return { L, B, T, peakRps: (T / (A.days * 86400)) * A.peak }; };
  out.load = [];
  for (const dau of [10000, 30000, 100000]) out.load.push({ dau, ...(await openLoop(vol(dau).peakRps, SECONDS)) });
  out.capacity = await closedLoop(16, Math.max(10, SECONDS / 2));

  // ---- 5) 재무모델 v4 A안 산식 (아키텍처비교!F열과 같은 식)
  const P = {
    base: 5, reqInc: 10e6, reqUsd: 0.3, cpuInc: 30e6, cpuUsd: 0.02, wInc: 50e6, wUsd: 1, rInc: 25e9, rUsd: 0.001, gbInc: 5, gbUsd: 0.75,
    sideReq: 73200, sideCpu: 8940000, rollupW: 5160960, sideR: 10e6, keepDays: 1, srcGB: 6.35, logRate: 0.1, logKB: 4.84, errGB: 1, logDays: 7,
    logInc: 50, logUsd: 0.25, logStInc: 10, logStUsd: 0.1, waeInc: 10e6, waeUsd: 0.25, wae: 1, src: 1
  };
  function costA(dau, a) {
    const { L, B, T } = vol(dau);
    const req = Math.max(0, T + P.sideReq - P.reqInc) / 1e6 * P.reqUsd;
    const cpu = Math.max(0, T * a.cpuMs + P.sideCpu - P.cpuInc) / 1e6 * P.cpuUsd;
    const w = Math.max(0, B * a.wBatch + L * a.wRow + P.src * a.rollupW - P.wInc) / 1e6 * P.wUsd;
    const r = Math.max(0, T * a.rBatch + L * a.rRow + P.src * P.sideR - P.rInc) / 1e6 * P.rUsd;
    const gb = B / A.days * P.keepDays * a.receiptKB / 1e6 + P.src * P.srcGB;
    const st = Math.max(0, gb - P.gbInc) * P.gbUsd;
    const logGB = (T + P.sideReq) * P.logRate * P.logKB / 1e6 + P.errGB;
    const logs = Math.max(0, logGB - P.logInc) * P.logUsd + Math.max(0, logGB * P.logDays / A.days - P.logStInc) * P.logStUsd;
    const wae = Math.max(0, B - P.waeInc) / 1e6 * P.waeUsd * P.wae;
    const writes = B * a.wBatch + L * a.wRow + P.src * a.rollupW;
    return { usd: r2(P.base + req + cpu + w + r + st + logs + wae), d1_writes_m: r2(writes / 1e6), d1_write_usd: r2(w), cpu_usd: r2(cpu), storage_gb: r2(gb) };
  }
  const assumed = { cpuMs: 5, wBatch: 4, wRow: 2, rBatch: 4, rRow: 2, rollupW: P.rollupW, receiptKB: 1 };
  const d = out.d1_per_request;
  const cpuMeasured = Math.max(...out.load.map((x) => x.workerd_cpu_ms_per_req));
  // merge: 15분 cron 기준 월 실행 횟수 × 데이터 변화 없는 재실행 1회 비용(이 테넌트의 셀 수 기준)
  const mergeRunsMonth = 30 * 96;
  const measured = {
    cpuMs: cpuMeasured,
    // ingest_stats 카운터 쓰기까지 포함한 요청당 값을 배치 고정분/행당으로 나눈다
    wBatch: d.per_batch_fixed_written, wRow: d.per_row_written,
    rBatch: d.per_batch_fixed_read, rRow: d.per_row_read,
    // 모델 B20과 같은 조밀 셀 기준(14채널×4플랫폼 = 분당 56셀)으로 환산: 정상 회차(최근 15분 변경) 쓰기 × 월 회차
    rollupW: out.merge.run_last15_changed_written / out.merge.cells_per_minute * 56 * mergeRunsMonth,
    receiptKB: out.storage.receipt_bytes / 1000
  };
  out.model_compare = {
    inputs: { assumed, measured: Object.fromEntries(Object.entries(measured).map(([k, v]) => [k, r2(v)])), merge_runs_per_month: mergeRunsMonth, merge_scale: '분당 56셀(14채널×4플랫폼, 모델 B20 기준)' },
    rows: [10000, 30000, 100000].map((dau) => ({ dau, volume: Object.fromEntries(Object.entries(vol(dau)).map(([k, v]) => [k, r2(k === 'peakRps' ? v : v / 1e6)])), assumed: costA(dau, assumed), measured: costA(dau, measured) }))
  };
  out.notes.push('CPU는 로컬 workerd 프로세스 CPU(로컬 SQLite·D1 서비스 포함)라 Cloudflare 과금 CPU보다 크게 나오는 상한값이다.');
  out.notes.push('지연은 Node→로컬 workerd 왕복 포함. 원격 D1의 네트워크 지연은 포함하지 않는다(원격 측정은 승인 필요).');
  out.notes.push('merge 비용은 셀 수(채널×플랫폼×클라이언트×분)에 비례하고 DAU와는 거의 무관하다. 측정 테넌트(분당 9셀) 값을 분당 56셀로 환산했다.');
} catch (e) {
  out.error = e.stack || String(e);
} finally {
  await mf.dispose();
}
const text = JSON.stringify(out, null, 2);
if (OUT) fs.writeFileSync(path.join(ROOT, OUT), text + '\n');
console.log(text);
if (out.error) process.exit(1);
