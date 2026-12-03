// On-Air Insight 합성 시나리오(P8 §3) 생성기. 결정론적 시드. 실제 방송사·채널·사용자와 무관한 demo_ id만 쓴다.
//   node scripts/generate-onair-scenario.mjs [--summary]
// 출력: 리포트 DB 테이블에 그대로 넣을 집계 행(report_15m, report_boundary, 참조 테이블).
// - 15분 집계·경계 카운터는 "수집기가 merge 뒤 리포트 DB에 남기는 형태"를 직접 만든다(28일치를 SDK로 돌리지 않음).
// - S7 도입 경로 비교만은 같은 합성 세션을 L3 경계 판정(audience-sdk/src/boundary.mjs)과 L2 변환기(audience-byo)로
//   실제 계산한다(P8 §5.1: 하드코딩 금지).
import { evaluateBoundary } from '../audience-sdk/src/boundary.mjs';
import { convertEvents } from '../audience-byo/src/convert.mjs';
import { prng } from './generate-audience-fixtures.mjs';

export const KST = 9 * 3600;
export const kstMidnight = (date) => Date.parse(`${date}T00:00:00+09:00`) / 1000;
export const kstDate = (sec) => new Date((sec + KST) * 1000).toISOString().slice(0, 10);
const addDays = (date, n) => kstDate(kstMidnight(date) + n * 86400);

export const SCENARIO = {
  first: '2026-10-28', // 경계 4주 비교를 위해 35일 생성. 기본 보고 기간은 마지막 28일(11-04~12-01)
  last: '2026-12-01',
  reportFrom: '2026-11-04',
  change: '2026-11-18', // 15일차
  confounder: '2026-11-24', // 21일차
  holeDate: '2026-11-29', // 일요일 09:00 특집(편성 이력 누락)
  spikeDates: ['2026-11-26', '2026-11-27', '2026-11-30'], // 19~20시 버퍼링 급증(마지막 7일 중 3일)
  weeklyC1Hours: 15900
};

export const SLOTS = [
  { hh: 0, title: '심야 재즈', ends: 6, r5: 0.8, p: 14 },
  { hh: 6, title: '아침 뉴스쇼', ends: 8, r5: 0.86, p: 160 },
  { hh: 8, title: '출근길 음악', ends: 10, r5: 0.83, p: 210 },
  { hh: 10, title: '오전 토크', ends: 12, r5: 0.84, p: 120 },
  { hh: 12, title: '정오의 리퀘스트', ends: 14, r5: 0.8, p: 110, inflow: true },
  { hh: 14, title: '오후 교통 정보쇼', ends: 18, r5: 0.82, p: 100 },
  { hh: 18, title: '퇴근길 라디오', ends: 20, r5: 0.85, p: 260 },
  { hh: 20, title: '저녁 뉴스 브리핑', ends: 24, r5: 0.83, p: 140 }
];

const FS = {
  car: [0.04, 0.18, 0.30, 0.24, 0.16, 0.0642, 0.0108, 0.005], // p95 ≈ 6.4초 → Q-03
  web: [0.10, 0.35, 0.35, 0.12, 0.05, 0.02, 0.008, 0.002],
  android: [0.08, 0.30, 0.38, 0.14, 0.07, 0.02, 0.008, 0.002]
};

// 하루 동시 재생 곡선(KST 시): 7~8시·18시 정점, 3~5시 최저
function shape(h) {
  const g = (m, w) => Math.exp(-(((h - m) / w) ** 2));
  return 0.12 + 1.7 * g(7.6, 1.4) + 1.35 * g(18.2, 1.7) + 0.75 * g(12.5, 3.2) + 0.35 * g(22, 1.5) - 0.08 * g(4, 1.2);
}
const SHAPE_SUM = Array.from({ length: 96 }, (_, i) => shape(i / 4 + 0.125)).reduce((a, b) => a + b, 0);

function carry() {
  const m = new Map();
  return (key, x) => { const v = x + (m.get(key) || 0); const n = Math.floor(v + 1e-9); m.set(key, v - n); return n; };
}
function gauss(rnd) { return Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd()); }

export const TENANTS = {
  onair_a: { label: '데모 방송 A (가상)', source: 'demo_onair_a', channel: 'demo_fm', seed: 20261104, effects: true,
    platforms: { web: { share: 0.45, clients: { chrome: 0.6, safari: 0.25, samsung: 0.15 } }, android: { share: 0.40, clients: { app: 1 } }, car: { share: 0.15, clients: { app: 1 } } } },
  onair_b: { label: '데모 방송 B (가상)', source: 'demo_onair_b', channel: 'demo_fm_b', seed: 20261105, effects: false, scale: 0.3,
    platforms: { web: { share: 1, clients: { chrome: 0.6, safari: 0.25, samsung: 0.15 } } } }
};

function startRate(t, platform, client, date) {
  if (!t.effects) return 0.95;
  if (platform === 'web') return client === 'safari' ? 0.903 : (date < SCENARIO.change ? 0.954 : 0.996);
  return platform === 'android' ? 0.935 : 0.92;
}
function bufferRate(t, platform, date) {
  if (!t.effects) return 0.018;
  if (platform === 'web') return date < SCENARIO.change ? 0.028 : 0.019;
  return platform === 'android' ? 0.015 : 0.022;
}

export function generateTenant(key) {
  const t = TENANTS[key];
  const rnd = prng(t.seed);
  const c = carry();
  const dates = [];
  for (let d = SCENARIO.first; d <= SCENARIO.last; d = addDays(d, 1)) dates.push(d);
  const meanConc = (SCENARIO.weeklyC1Hours / 7 / 24) * (t.scale || 1);
  // 일 단위 잡음. android 대조군은 변경 전 14일 잡음 값을 변경 후 14일에 순서만 바꿔 다시 쓴다(A5: 대조군 차이 ≈ 0)
  const dayNoise = {};
  for (const p of Object.keys(t.platforms)) {
    const pre = dates.map(() => ({ vol: 1 + 0.04 * gauss(rnd), ss: 0.003 * gauss(rnd), buf: 1 + 0.05 * gauss(rnd) }));
    if (p === 'android' && t.effects) {
      const ci = dates.indexOf(SCENARIO.change);
      for (let i = 0; i < 14; i += 1) pre[ci + i] = { ...pre[ci - 14 + ((i * 5) % 14)] };
    }
    dayNoise[p] = pre;
  }
  const report15 = []; const conn = [];
  const hole = { from: kstMidnight(SCENARIO.holeDate) + 9 * 3600, to: kstMidnight(SCENARIO.holeDate) + 18 * 3600 };
  dates.forEach((date, di) => {
    const day0 = kstMidnight(date);
    const sunday = new Date(`${date}T00:00:00Z`).getUTCDay() === 0;
    for (let q = 0; q < 96; q += 1) {
      const bucket = day0 + q * 900; const h = Math.floor(q / 4);
      let conc = meanConc * shape(q / 4 + 0.125) * (96 / SHAPE_SUM);
      if (sunday) conc *= 0.97;
      for (const [p, pc] of Object.entries(t.platforms)) {
        const n = dayNoise[p][di];
        let connMs = 0;
        for (const [client, cs] of Object.entries(pc.clients)) {
          const k = `${p}|${client}`;
          const played = Math.round(conc * pc.share * cs * n.vol * (1 + 0.03 * gauss(rnd)) * 900_000);
          const spike = t.effects && h === 19 && SCENARIO.spikeDates.includes(date) && p !== 'android' ? 3 : 1;
          const br = bufferRate(t, p, date) * n.buf * spike * (1 + 0.04 * gauss(rnd));
          const attempts = c(`${k}|a`, (played / 3_600_000) * 0.69);
          const ssBase = startRate(t, p, client, date) + n.ss;
          const starts = c(`${k}|s`, attempts * Math.min(1, ssBase));
          const fs = (FS[p] || FS.web).map((x, i) => c(`${k}|fs${i}`, starts * x));
          const reconnect = c(`${k}|ra`, starts * 0.06);
          report15.push({
            bucket, source_id: t.source, platform: p, client, channel: t.channel,
            played_ms: played, muted_ms: Math.round(played * 0.0371), idle_long_ms: Math.round(played * 0.0384 * (h < 6 ? 2.2 : 0.95)),
            buffering_ms: Math.round((played * br) / (1 - br)), starts, attempts,
            qualified5: c(`${k}|q`, starts * 0.62), stops: c(`${k}|st`, starts * 0.98),
            fs0: fs[0], fs1: fs[1], fs2: fs[2], fs3: fs[3], fs4: fs[4], fs5: fs[5], fs6: fs[6], fs7: fs[7],
            reconnect_attempts: reconnect, reconnect_ok: c(`${k}|ro`, reconnect * (p === 'car' ? 0.82 : p === 'web' ? 0.93 : 0.9)),
            batches: Math.max(1, c(`${k}|b`, (played / 3_600_000) * 2)), revision: 1, merged_at: (day0 + 86400 + 3600) * 1000
          });
          connMs += played;
        }
        conn.push({ bucket, platform: p, channel: t.channel, connected_ms: Math.round(connMs * 1.157) });
      }
    }
  });
  // 편성 이력·경계 카운터
  const schedule = []; const boundaries = [];
  const delayed = Object.keys(t.platforms).filter((p) => p !== 'car'); // car: 지연 UNKNOWN → 기기가 경계 판정을 하지 않음
  const lastDate = SCENARIO.last;
  for (const date of dates) {
    const day0 = kstMidnight(date);
    for (const s of SLOTS) {
      let from = day0 + s.hh * 3600; let to = day0 + s.ends * 3600;
      if (t.effects && date === SCENARIO.holeDate) {
        if (from >= hole.from && from < hole.to) continue; // 특집 시간대: 편성 이력 없음
        if (to > hole.from && from < hole.from) to = hole.from;
      }
      const id = `${t.channel}:${date}T${String(s.hh).padStart(2, '0')}:00`;
      schedule.push({ channel: t.channel, boundary_id: id, starts_at: from, ends_at: to, title: `${s.title} (가상)` });
      const pTotal = s.hh === 0 ? 14 : Math.round(s.p * (t.scale || 1) * (1 + 0.06 * gauss(rnd)));
      let r5 = s.r5 + 0.012 * gauss(rnd);
      if (t.effects && s.hh === 8 && date === lastDate) r5 = 0.71;
      const wsum = delayed.reduce((a, p) => a + t.platforms[p].share, 0);
      let left = pTotal;
      delayed.forEach((p, i) => {
        const pre = i === delayed.length - 1 ? left : Math.round((pTotal * t.platforms[p].share) / wsum);
        left -= pre;
        const retained = Math.round(pre * r5);
        const jf = t.effects && s.inflow ? 1.3 : 0.6;
        boundaries.push({ boundary_id: id, source_id: t.source, platform: p, channel: t.channel, pre, retained5: retained, joined5: Math.round((pre - retained) * jf), truncated: Math.round(pre * 0.01), batches: pre, revision: 1, merged_at: (day0 + 86400 + 3600) * 1000 });
      });
    }
    if (t.effects && date === SCENARIO.holeDate) {
      schedule.push({ channel: t.channel, boundary_id: `${t.channel}:${date}T18:00`, starts_at: hole.to, ends_at: day0 + 20 * 3600, title: `${SLOTS[6].title} (가상)` });
    }
  }
  const dedupSchedule = [...new Map(schedule.map((r) => [r.boundary_id, r])).values()];
  const reportTo = kstMidnight(lastDate) + 86400;
  const last7 = reportTo - 7 * 86400;
  const delay = t.effects ? [
    { channel: t.channel, platform: 'web', stream_path: 'hls_main', status: 'MEASURED', delay_sec: 18.4, uncertainty_sec: 1.2, method: '큐 시각 대조 12회', sample_n: 12, measured_at: '2026-11-28', valid_until: '2027-02-28', measured_by: 'demo', note: '가상' },
    { channel: t.channel, platform: 'android', stream_path: 'hls_main', status: 'ESTIMATED', delay_sec: 24, uncertainty_sec: 6, method: 'HLS 세그먼트 × 버퍼 수', sample_n: null, measured_at: null, valid_until: '2027-01-31', measured_by: 'demo', note: '가상' },
    { channel: t.channel, platform: 'car', stream_path: 'car_relay', status: 'UNKNOWN', delay_sec: null, uncertainty_sec: null, method: null, sample_n: null, measured_at: null, valid_until: null, measured_by: null, note: '차량 경로 지연 미측정(가상)' }
  ] : [
    { channel: t.channel, platform: 'web', stream_path: 'hls_main', status: 'MEASURED', delay_sec: 15.0, uncertainty_sec: 1.0, method: '큐 시각 대조 8회', sample_n: 8, measured_at: '2026-11-20', valid_until: '2027-02-20', measured_by: 'demo', note: '가상' }
  ];
  const sumC1 = report15.filter((r) => r.bucket >= last7 && r.bucket < reportTo).reduce((a, r) => a + r.played_ms, 0) / 3_600_000;
  const out = {
    tenant: key, label: t.label, source: t.source, channel: t.channel,
    report_15m: report15, connection_15m: conn, report_boundary: boundaries, schedule: dedupSchedule, delay_register: delay,
    change_events: t.effects ? [{ change_id: 'chg_web_v24', channel: t.channel, at: kstMidnight(SCENARIO.change), title: '웹 플레이어 v2.4 배포 (가상)', kind: 'player_release', treated_platform: 'web', control_platform: 'android', window_days: 14 }] : [],
    confounders: t.effects ? [{ channel: t.channel, at: kstMidnight(SCENARIO.confounder), note: '가상 특집 편성 (21일차)' }] : [],
    reconciliation: t.effects ? [
      { rec_id: 'rec_a', channel: t.channel, label: '(a) 전체 서버 로그 vs SDK opt-in 관측', period_from: last7, period_to: reportTo, sdk_value: +(sumC1 * 0.62).toFixed(1), server_value: +sumC1.toFixed(1), unit: 'h', same_population: 0, same_period: 1, same_definition: 0, decomposition: JSON.stringify([{ k: '정의 차이', v: -0.04 }, { k: '결측(opt-out)', v: -0.33 }, { k: '지연 도착', v: -0.005 }, { k: '중복 제거', v: -0.005 }]), note: 'opt-in 62%: 모집단이 달라 비교 판정 대상 아님' },
      { rec_id: 'rec_b', channel: t.channel, label: '(b) 테스트 기기군 C0 전송 미디어 초 대응', period_from: last7, period_to: reportTo, sdk_value: 1027, server_value: 1000, unit: 'media_s(×100)', same_population: 1, same_period: 1, same_definition: 1, decomposition: JSON.stringify([{ k: '정의 차이', v: 0.012 }, { k: '결측', v: -0.003 }, { k: '지연 도착', v: 0.008 }, { k: '중복 제거', v: 0.01 }]), note: '같은 모집단·기간·정의' }
    ] : [],
    path_compare: t.effects ? simulatePaths(t.channel, kstMidnight(lastDate) + 8 * 3600, t.seed) : [],
    ingest_stats: dates.flatMap((date) => {
      const m = kstMidnight(date);
      const acc = report15.filter((r) => r.bucket >= m && r.bucket < m + 86400).reduce((a, r) => a + r.batches, 0);
      return [
        { minute: m, outcome: 'accepted', n: acc }, { minute: m, outcome: 'duplicate', n: Math.round(acc * 0.004) },
        { minute: m, outcome: 'late_accepted', n: Math.round(acc * 0.011) }, { minute: m, outcome: 'rejected:bad_row_value', n: 3 },
        { minute: m, outcome: 'rejected:rights_denied', n: t.effects ? 1 : 0 }
      ].filter((x) => x.n > 0);
    }),
    merge_state: { name: 'rollup', watermark_minute: reportTo - 3600, last_run_at: (reportTo + 600) * 1000, last_window_from: reportTo - 86400, last_window_to: reportTo }
  };
  return out;
}

// S7: 같은 합성 세션(08:00 경계 전후)을 세 경로로 계산한다.
export function simulatePaths(channel, tauSec, seed = 1) {
  const rnd = prng(seed ^ 0x5eed);
  const tau = tauSec * 1000;
  const U = (a, b) => a + (b - a) * rnd();
  const sessions = [];
  const push = (start, end) => sessions.push({ start: Math.round(start), end: Math.round(end) });
  for (let i = 0; i < 400; i += 1) { // 경계 직전부터 재생 중
    const start = tau - U(60_000, 25 * 60_000);
    push(start, rnd() < 0.71 ? tau + U(310_000, 60 * 60_000) : tau + U(5_000, 295_000));
  }
  for (let i = 0; i < 70; i += 1) { const s = tau + U(0, 290_000); push(s, s + U(10 * 60_000, 60 * 60_000)); } // 경계 뒤 진입
  for (let i = 0; i < 100; i += 1) { const s = tau - U(20 * 60_000, 60 * 60_000); push(s, Math.min(tau - 70_000, s + U(60_000, 20 * 60_000))); } // 경계 전 종료
  for (let i = 0; i < 50; i += 1) { const s = tau + U(310_000, 20 * 60_000); push(s, s + U(5 * 60_000, 30 * 60_000)); } // 판정 창 뒤 시작
  const failed = Array.from({ length: Math.round(sessions.length * 0.0627) }, () => Math.round(tau + U(-30 * 60_000, 20 * 60_000)));
  const b = { boundary_id: `${channel}:x`, channel, at_ms: tau, delay_status: 'MEASURED', uncertainty_ms: 0 };
  // L3: 기기 안 판정(측정기와 같은 정의)
  let pre = 0; let ret = 0;
  for (const s of sessions) { const r = evaluateBoundary([[s.start, s.end]], [s.start], b); pre += r.pre; ret += r.retained5; }
  const l3r5 = ret / pre;
  const l3ss = sessions.length / (sessions.length + failed.length);
  // L2: 고객의 GA4형 추출본(가상). heartbeat 없음, 앱 강제 종료로 stop 일부 누락, user_pseudo_id 포함(변환기가 버려야 함)
  const ev = (ts, name, sid) => ({ event_timestamp: String(ts * 1000), event_name: name, user_pseudo_id: `demo_upid_${sid % 97}`, event_params: [{ key: 'channel_id', value: { string_value: channel } }, { key: 'ga_session_id', value: { int_value: sid } }] });
  const events = [];
  const drop = prng(seed ^ 0xd0); // 누락 여부는 별도 시드(세션 생성과 독립)
  sessions.forEach((s, i) => {
    events.push(ev(s.start - 1500, 'audio_start_request', i), ev(s.start, 'audio_playing', i));
    if (drop() >= 0.25) events.push(ev(s.end, 'audio_stop', i));
  });
  failed.forEach((at, j) => {
    const sid = 100000 + j;
    if (drop() >= 0.15) events.push(ev(at, 'audio_start_request', sid)); // 로딩 단계 실패는 요청 이벤트가 남지 않음
    events.push(ev(at + 2000, 'audio_error', sid));
  });
  const mapping = { ts_unit: 'us', fields: { ts: 'event_timestamp', event: 'event_name', channel: 'event_params.channel_id', session: 'event_params.ga_session_id' }, events: { attempt: ['audio_start_request', 'play_click'], start: ['audio_playing'], heartbeat: ['audio_progress'], stop: ['audio_pause', 'audio_stop'], error: ['audio_error'] } };
  const l2 = convertEvents(events, mapping, { boundaries: [b] });
  const l2b = l2.boundaries[0];
  const l2r5 = l2b.retained5 / l2b.pre;
  const sum = (k) => l2.rows.reduce((a, r) => a + r[k], 0);
  const l2ss = sum('starts') / sum('attempts');
  // L1: 서버 연결 로그(가상). 경계 직전(τ−30초)과 τ+5분 동시 연결 수 차이만 볼 수 있다
  const at = (x) => sessions.filter((s) => s.start <= x && s.end > x).length;
  const nf = (at(tau + 300_000) - at(tau - 30_000)) / at(tau - 30_000);
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  return [
    { channel, question: 'boundary_0800', path: 'L1', value: (nf * 100).toFixed(1), label: `NF ${nf >= 0 ? '+' : ''}${(nf * 100).toFixed(0)}% (근사)`, caveat: '유입·이탈 구분 불가' },
    { channel, question: 'boundary_0800', path: 'L2', value: l2r5.toFixed(3), label: `이벤트 기반 근사 유지율 ${l2r5.toFixed(2)}`, caveat: l2.quality.caveats[0] || '' },
    { channel, question: 'boundary_0800', path: 'L3', value: l3r5.toFixed(3), label: `R5 ${l3r5.toFixed(2)}`, caveat: `정상 (기기 내 판정, P(b)=${pre})` },
    { channel, question: 'start_success', path: 'L1', value: '', label: '산출 불가', caveat: '서버 로그에 재생 시도·실패가 남지 않음' },
    { channel, question: 'start_success', path: 'L2', value: l2ss.toFixed(4), label: pct(l2ss), caveat: '이벤트 누락 가능 (로딩 실패 시 요청 이벤트 없음)' },
    { channel, question: 'start_success', path: 'L3', value: l3ss.toFixed(4), label: pct(l3ss), caveat: '정상' }
  ];
}

export function generateScenario() {
  return Object.keys(TENANTS).map(generateTenant);
}

const COLS = {
  report_15m: null, connection_15m: null, report_boundary: null, schedule: null, delay_register: null,
  change_events: null, confounders: null, reconciliation: null, path_compare: null, ingest_stats: null
};
export async function loadScenario(db, scenarios = generateScenario()) {
  for (const sc of scenarios) {
    for (const table of Object.keys(COLS)) {
      const rows = sc[table];
      if (!rows.length) continue;
      const cols = Object.keys(rows[0]);
      const sql = table === 'ingest_stats'
        ? 'INSERT INTO ingest_stats (minute, outcome, n) VALUES (?1, ?2, ?3) ON CONFLICT(minute, outcome) DO UPDATE SET n = n + excluded.n'
        : `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `?${i + 1}`).join(', ')})`;
      for (let i = 0; i < rows.length; i += 500) await db.batch(rows.slice(i, i + 500).map((r) => db.prepare(sql).bind(...cols.map((k) => r[k]))));
    }
    const m = sc.merge_state;
    await db.prepare('INSERT OR REPLACE INTO merge_state (name, watermark_minute, last_run_at, last_window_from, last_window_to) VALUES (?1, ?2, ?3, ?4, ?5)').bind(m.name, m.watermark_minute, m.last_run_at, m.last_window_from, m.last_window_to).run();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const sc of generateScenario()) {
    const to = kstMidnight(SCENARIO.last) + 86400; const from = to - 7 * 86400;
    const w = sc.report_15m.filter((r) => r.bucket >= from && r.bucket < to);
    const sum = (k) => w.reduce((a, r) => a + r[k], 0);
    console.log(sc.tenant, { rows15: sc.report_15m.length, boundaries: sc.report_boundary.length, weeklyC1h: (sum('played_ms') / 3.6e6).toFixed(0), paths: sc.path_compare.map((p) => `${p.question}/${p.path}=${p.label}`) });
  }
}
