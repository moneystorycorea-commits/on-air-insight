// On-Air Insight 리포트 엔진(P8 S1~S7, P5 §4·§5·§7·§9). 리포트 DB의 비개인 집계만 읽는다.
// - 고정 리포트만 제공한다. 임의 SQL·임의 필터·원시 행 내보내기 없음.
// - 모든 쿼리는 테넌트 범위(source_id, channel)로 묶는다. 테넌트 간 합산·비교 리포트는 없다.
// - 규칙 엔진 결과는 "검토 권고"이며 원인 확정이 아니다. 모든 카드에 근거 수치·표본·기간·지연 상태를 붙인다.
export const DEFINITIONS_VERSION = 'v0.2';
export const REPORTS = ['overview', 'programs', 'qoe', 'diagnostics', 'compare', 'quality', 'paths', 'governance', 'live', 'switches', 'campaigns'];
const DAY = 86400;
const KST = 9 * 3600;
const MAX_DAYS = 35;
export const FS_EDGES = [0, 500, 1000, 2000, 3000, 5000, 8000, 13000, 20000];
const FS_COLS = ['fs0', 'fs1', 'fs2', 'fs3', 'fs4', 'fs5', 'fs6', 'fs7'];
const SUM_FIELDS = ['played_ms', 'muted_ms', 'idle_long_ms', 'buffering_ms', 'starts', 'attempts', 'qualified5', 'stops', ...FS_COLS, 'reconnect_attempts', 'reconnect_ok', 'batches'];

export const RULES = [
  { id: 'Q-01', title: '플랫폼별 시작 실패', threshold: '특정 플랫폼·브라우저 시작 성공률이 전체 대비 3%p 이상 낮음, 시도 ≥ 200', window: '보고 기간 전체', advice: '해당 브라우저의 자동재생 정책·코덱·HLS 지원 점검을 검토해 보세요.' },
  { id: 'Q-02', title: '시간대 혼잡', threshold: '특정 시간대 버퍼링 비율이 주간 중앙값의 2배 이상, 2일 이상 반복', window: '마지막 7일', advice: 'CDN·비트레이트 단계·세그먼트 길이 점검을 검토해 보세요.' },
  { id: 'Q-03', title: '초기 지연', threshold: '첫 소리 지연 p95 > 5초', window: '보고 기간 전체', advice: '프리로드와 시작 세그먼트 크기 조정을 검토해 보세요.' },
  { id: 'P-01', title: '경계 이탈 증가', threshold: '경계 유지율(R5)이 같은 요일·같은 경계 4주 평균보다 10%p 이상 낮음, P(b) ≥ 50', window: '경계의 최근 날짜 vs 앞선 같은 요일 4회', advice: '해당 경계 직전·직후 구성(광고·안내 멘트·코너 순서) 검토를 권고합니다.' },
  { id: 'P-02', title: '유입형 경계', threshold: '경계 신규 진입(J5)이 경계 이탈보다 큰 상태가 4주 연속', window: '최근 4주(주 단위 합)', advice: '해당 프로그램 시작 시각 고지·푸시 활용 검토를 권고합니다.' },
  { id: 'D-01', title: '지표 신뢰 저하(지연 미상·만료)', threshold: '지연 레지스터 UNKNOWN 또는 만료', window: '현재 레지스터', advice: '해당 경로의 방송 지연 실측을 요청하는 것을 검토해 보세요.' },
  { id: 'D-02', title: '편성 이력 누락', threshold: '미분류 재생 비율 > 5%', window: '마지막 7일', advice: '특집·임시 편성 이력 제공 요청을 검토해 보세요.' }
];

export const kstDate = (sec) => new Date((sec + KST) * 1000).toISOString().slice(0, 10);
export const kstMidnight = (date) => Date.parse(`${date}T00:00:00+09:00`) / 1000;
const kstHour = (sec) => Math.floor(((sec + KST) % DAY) / 3600);
const kstHHMM = (sec) => new Date((sec + KST) * 1000).toISOString().slice(11, 16);
const dow = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();
const r4 = (x) => (x == null || !Number.isFinite(x) ? null : +x.toFixed(4));
const ratio = (a, b) => (b ? a / b : null);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const DOW_KO = ['일', '월', '화', '수', '목', '금', '토'];

export function parsePeriod(q, asOfDate) {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  const to = q.get('to') || q.get('from') || asOfDate; // from만 주면 하루
  if (!re.test(to)) return null;
  const toSec = kstMidnight(to) + DAY;
  const from = q.get('from') || kstDate(toSec - 28 * DAY);
  if (!re.test(from)) return null;
  const fromSec = kstMidnight(from);
  if (!Number.isFinite(fromSec) || !Number.isFinite(toSec) || toSec <= fromSec || (toSec - fromSec) / DAY > MAX_DAYS) return null;
  return { from: fromSec, to: toSec, label: { from, to, tz: 'Asia/Seoul (KST 표시, UTC epoch 저장)' } };
}

export function fsPercentile(hist, p) {
  const n = hist.reduce((a, b) => a + b, 0);
  if (!n) return null;
  const target = p * n; let cum = 0;
  for (let i = 0; i < hist.length; i += 1) {
    if (cum + hist[i] >= target && hist[i] > 0) return Math.round(FS_EDGES[i] + ((target - cum) / hist[i]) * (FS_EDGES[i + 1] - FS_EDGES[i]));
    cum += hist[i];
  }
  return FS_EDGES[FS_EDGES.length - 1];
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function bootstrapDiff(pre, post, { iterations = 1000, seed = 1 } = {}) {
  const rnd = mulberry32(seed);
  const pick = (xs) => { let s = 0; for (let i = 0; i < xs.length; i += 1) s += xs[Math.floor(rnd() * xs.length)]; return s / xs.length; };
  const diffs = [];
  for (let i = 0; i < iterations; i += 1) diffs.push(pick(post) - pick(pre));
  diffs.sort((a, b) => a - b);
  return { lo: diffs[Math.floor(0.025 * iterations)], hi: diffs[Math.ceil(0.975 * iterations) - 1], iterations, seed };
}
const hashSeed = (s) => { let h = 0x811c9dc5; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return h; };

// ---------- 쿼리 도우미(모두 테넌트 범위로 묶음) ----------
// 범위 = 허용된 (source, channel) 조합. ?1 = 조합 목록 JSON, ?2 = 채널 목록 JSON(인덱스용 보조 조건)
const SCOPE = "(source_id || '|' || channel) IN (SELECT value FROM json_each(?1)) AND channel IN (SELECT value FROM json_each(?2))";
const CHSCOPE = 'channel IN (SELECT value FROM json_each(?1))';
async function rows15(db, scope, from, to, group, extraWhere = '', extra = []) {
  const by = group ? group.split(',').map((g) => (g.match(/\bAS (\w+)\s*$/) || [])[1] || g.trim()).join(', ') : '';
  const sql = `SELECT ${group ? `${group},` : ''} ${SUM_FIELDS.map((f) => `SUM(${f}) ${f}`).join(', ')}, MAX(revision) revision
    FROM report_15m WHERE ${SCOPE} AND bucket >= ?3 AND bucket < ?4 ${extraWhere} ${group ? `GROUP BY ${by} ORDER BY ${by}` : ''}`;
  const { results } = await db.prepare(sql).bind(JSON.stringify(scope.pairs), JSON.stringify(scope.channels), from, to, ...extra).all();
  return results || [];
}
const DAYKEY = `((bucket + ${KST}) / ${DAY})`;
const HOURKEY = `(((bucket + ${KST}) % ${DAY}) / 3600)`;

function qoeOf(r) {
  const hist = FS_COLS.map((k) => r[k] || 0);
  return {
    attempts: r.attempts || 0, starts: r.starts || 0,
    start_success: r4(ratio(r.starts || 0, r.attempts || 0)),
    fs_p50_ms: fsPercentile(hist, 0.5), fs_p95_ms: fsPercentile(hist, 0.95), fs_n: hist.reduce((a, b) => a + b, 0),
    buffering_ratio: r4(ratio(r.buffering_ms || 0, (r.played_ms || 0) + (r.buffering_ms || 0))),
    // 재연결은 SDK v3.1이 수집하지 않는다(행에 필드 없음). 0으로 보이면 "재연결 실패 없음"으로 오해되므로 값을 내지 않는다.
    reconnect_success: 'NOT_AVAILABLE', reconnect_note: 'SDK 미수집 (v3.1)'
  };
}

async function delayRegister(db, scope) {
  const { results } = await db.prepare(`SELECT * FROM delay_register WHERE ${CHSCOPE} ORDER BY platform`).bind(JSON.stringify(scope.channels)).all();
  return results || [];
}
const CONF = { MEASURED: 3, ESTIMATED: 2, UNKNOWN: 0 };
const CONF_LABEL = { 3: '높음', 2: '보통', 0: '산출 안 함' };
function delayInfo(reg, asOf) {
  const by = {};
  for (const r of reg) {
    const expired = r.valid_until ? r.valid_until < asOf : r.status !== 'UNKNOWN' && r.status !== 'ESTIMATED';
    by[r.platform] = { ...r, expired, effective: expired ? 'UNKNOWN' : r.status };
  }
  return by;
}

async function boundariesOn(db, scope, date) {
  const from = kstMidnight(date);
  const { results } = await db.prepare(`SELECT boundary_id, starts_at, ends_at, title FROM schedule WHERE ${CHSCOPE} AND starts_at >= ?2 AND starts_at < ?3 ORDER BY starts_at`)
    .bind(JSON.stringify(scope.channels), from, from + DAY).all();
  return results || [];
}
async function boundaryCounts(db, scope, ids, platforms) {
  if (!ids.length) return new Map();
  const { results } = await db.prepare(`SELECT boundary_id, SUM(pre) pre, SUM(retained5) retained5, SUM(joined5) joined5, SUM(truncated) truncated FROM report_boundary
    WHERE ${SCOPE} AND boundary_id IN (SELECT value FROM json_each(?3)) AND platform IN (SELECT value FROM json_each(?4)) GROUP BY boundary_id`)
    .bind(JSON.stringify(scope.pairs), JSON.stringify(scope.channels), JSON.stringify(ids), JSON.stringify(platforms)).all();
  return new Map((results || []).map((r) => [r.boundary_id, r]));
}
const sameSlotId = (id, date) => id.replace(/:\d{4}-\d{2}-\d{2}T/, `:${date}T`);
const shiftDate = (date, days) => kstDate(kstMidnight(date) + days * DAY);

// 편성 경계 표(S2). platform: 'all' | 플랫폼 이름. 지연 UNKNOWN 플랫폼은 판정하지 않으므로 "산출 안 함".
async function programTable(db, scope, date, platform, delays, platformsAll) {
  const included = platform === 'all'
    ? platformsAll.filter((p) => delays[p] && delays[p].effective !== 'UNKNOWN')
    : (delays[platform] && delays[platform].effective !== 'UNKNOWN' ? [platform] : []);
  const conf = included.length ? Math.min(...included.map((p) => CONF[delays[p].effective])) : 0;
  const sched = await boundariesOn(db, scope, date);
  const ids = sched.map((s) => s.boundary_id);
  const prior = [1, 2, 3, 4].map((w) => shiftDate(date, -7 * w));
  const allIds = [...ids, ...ids.flatMap((id) => prior.map((d) => sameSlotId(id, d)))];
  const counts = await boundaryCounts(db, scope, allIds, included);
  return sched.map((s) => {
    const base = { boundary_id: s.boundary_id, time: kstHHMM(s.starts_at), title: s.title, delay_status: included.map((p) => `${p} ${delays[p].effective}`).join(' · ') || 'UNKNOWN', confidence: CONF_LABEL[conf] };
    if (!included.length) return { ...base, status: 'NOT_COMPUTED', note: '지연 UNKNOWN 플랫폼은 경계 유지율을 산출하지 않음' };
    const c = counts.get(s.boundary_id);
    if (!c) return { ...base, status: 'NO_DATA' };
    const priorR5 = prior.map((d) => counts.get(sameSlotId(s.boundary_id, d))).filter((x) => x && x.pre > 0).map((x) => x.retained5 / x.pre);
    const leavers = c.pre - c.retained5;
    const row = { ...base, status: 'OK', p: c.pre, retained5: c.retained5, joined5: c.joined5, leavers, truncated: c.truncated, prior_n: priorR5.length };
    if (c.pre < 20) return { ...row, status: 'SPARSE', note: '표본 부족(병합 권장)', retained5: null, joined5: null, leavers: null };
    const r5 = c.retained5 / c.pre; const avg = mean(priorR5);
    return { ...row, r5: r4(r5), j5: r4(c.joined5 / c.pre), r5_4w_avg: r4(avg), diff: avg == null ? null : r4(r5 - avg), net_flow: c.joined5 - leavers };
  });
}

// ---------- 규칙 엔진(P5 §9) ----------
export async function runDiagnostics(db, scope, period, asOf) {
  const cards = [];
  const periodLabel = (f, t) => `${kstDate(f)} ~ ${kstDate(t - DAY)}`;
  const last7 = period.to - 7 * DAY;
  const reg = await delayRegister(db, scope); const delays = delayInfo(reg, asOf);
  // Q-01
  const total = (await rows15(db, scope, period.from, period.to, null))[0] || {};
  const overall = ratio(total.starts, total.attempts);
  for (const g of await rows15(db, scope, period.from, period.to, 'platform, client')) {
    const rate = ratio(g.starts, g.attempts);
    if (g.attempts >= 200 && overall != null && overall - rate >= 0.03) {
      cards.push({ rule: 'Q-01', key: `Q-01:${g.platform}:${g.client}`, subject: `${g.platform} · ${g.client}`, evidence: `시작 성공률 ${(rate * 100).toFixed(1)}% (전체 ${(overall * 100).toFixed(1)}%, ${((overall - rate) * 100).toFixed(1)}%p 낮음)`, sample: `시도 ${g.attempts.toLocaleString('en-US')}회 (주당 약 ${Math.round(g.attempts / ((period.to - period.from) / DAY / 7)).toLocaleString('en-US')}회)`, period: periodLabel(period.from, period.to), confidence: g.attempts >= 1000 ? '높음 (시도 수 기반)' : '보통 (시도 수 기반)', delay: '해당 없음', layer: 'C1', values: { rate: r4(rate), overall: r4(overall), attempts: g.attempts } });
    }
  }
  // Q-02
  const cells = await rows15(db, scope, last7, period.to, `${DAYKEY} AS d, ${HOURKEY} AS h`);
  const cellRatio = cells.map((c) => ({ d: c.d, h: c.h, r: ratio(c.buffering_ms, c.played_ms + c.buffering_ms) || 0 }));
  const med = median(cellRatio.map((c) => c.r));
  for (let h = 0; h < 24; h += 1) {
    const hot = cellRatio.filter((c) => c.h === h && med && c.r >= 2 * med);
    if (hot.length >= 2) {
      const mult = mean(hot.map((c) => c.r / med));
      cards.push({ rule: 'Q-02', key: `Q-02:${h}`, subject: `${String(h).padStart(2, '0')}~${String(h + 1).padStart(2, '0')}시`, evidence: `버퍼링 비율이 주간 중앙값(${(med * 100).toFixed(2)}%)의 평균 ${mult.toFixed(1)}배`, sample: `${hot.length}일 반복 (${hot.map((c) => kstDate(c.d * DAY - KST)).join(', ')})`, period: periodLabel(last7, period.to), confidence: `반복 ${hot.length}일`, delay: '해당 없음', layer: 'C1', values: { hour: h, days: hot.length, multiple: +mult.toFixed(2) } });
    }
  }
  // Q-03
  for (const g of await rows15(db, scope, period.from, period.to, 'platform')) {
    const q = qoeOf(g);
    if (q.fs_p95_ms != null && q.fs_p95_ms > 5000) {
      cards.push({ rule: 'Q-03', key: `Q-03:${g.platform}`, subject: g.platform, evidence: `첫 소리 지연 p95 ${(q.fs_p95_ms / 1000).toFixed(1)}초 (p50 ${(q.fs_p50_ms / 1000).toFixed(1)}초)`, sample: `시작 ${q.fs_n.toLocaleString('en-US')}건`, period: periodLabel(period.from, period.to), confidence: q.fs_n >= 1000 ? '높음 (표본 수)' : '보통 (표본 수)', delay: '해당 없음', layer: 'C1', values: { p95_ms: q.fs_p95_ms } });
    }
  }
  // P-01 (최근 날짜의 경계 vs 앞선 같은 요일 4회), P-02 (4주 연속 J5 > 이탈)
  const platformsAll = Object.keys(delays);
  const endDate = kstDate(period.to - DAY);
  const table = await programTable(db, scope, endDate, 'all', delays, platformsAll);
  for (const r of table) {
    if (r.status === 'OK' && r.p >= 50 && r.diff != null && r.prior_n >= 4 && r.diff <= -0.10) {
      cards.push({ rule: 'P-01', key: `P-01:${r.time}`, subject: `${r.time} ${r.title}`, evidence: `R5 ${r.r5.toFixed(2)} (같은 요일 4주 평균 ${r.r5_4w_avg.toFixed(2)}, ${(r.diff * 100).toFixed(0)}%p)`, sample: `P(b) ${r.p}`, period: `${endDate}(${DOW_KO[dow(endDate)]}) vs 앞선 같은 요일 4회`, confidence: r.confidence, delay: r.delay_status, layer: 'C1', values: { r5: r.r5, avg: r.r5_4w_avg, p: r.p } });
    }
  }
  const included = platformsAll.filter((p) => delays[p].effective !== 'UNKNOWN');
  const conf = included.length ? CONF_LABEL[Math.min(...included.map((p) => CONF[delays[p].effective]))] : '산출 안 함';
  if (included.length) {
    const weeks = [0, 1, 2, 3].map((w) => [period.to - (w + 1) * 7 * DAY, period.to - w * 7 * DAY]);
    const { results } = await db.prepare(`SELECT s.starts_at, SUM(b.pre) pre, SUM(b.retained5) retained5, SUM(b.joined5) joined5 FROM report_boundary b JOIN schedule s ON s.boundary_id = b.boundary_id AND s.channel = b.channel
      WHERE (b.source_id || '|' || b.channel) IN (SELECT value FROM json_each(?1)) AND b.channel IN (SELECT value FROM json_each(?2)) AND b.platform IN (SELECT value FROM json_each(?3)) AND s.starts_at >= ?4 AND s.starts_at < ?5 GROUP BY s.boundary_id`)
      .bind(JSON.stringify(scope.pairs), JSON.stringify(scope.channels), JSON.stringify(included), weeks[3][0], period.to).all();
    const slot = new Map();
    for (const r of results || []) {
      const t = kstHHMM(r.starts_at); const w = weeks.findIndex(([f, to]) => r.starts_at >= f && r.starts_at < to);
      if (!slot.has(t)) slot.set(t, weeks.map(() => ({ pre: 0, joined5: 0, leavers: 0 })));
      const x = slot.get(t)[w]; x.pre += r.pre; x.joined5 += r.joined5; x.leavers += r.pre - r.retained5;
    }
    for (const [t, ws] of [...slot.entries()].sort()) {
      if (ws.every((x) => x.pre >= 20 && x.joined5 > x.leavers)) {
        const title = (table.find((r) => r.time === t) || {}).title || '';
        cards.push({ rule: 'P-02', key: `P-02:${t}`, subject: `${t} ${title}`, evidence: `신규 진입(J5)이 이탈보다 큼 4주 연속 (주별 J5/이탈: ${ws.slice().reverse().map((x) => `${x.joined5}/${x.leavers}`).join(', ')})`, sample: `주별 P(b) ${ws.slice().reverse().map((x) => x.pre).join(', ')}`, period: periodLabel(weeks[3][0], period.to), confidence: conf, delay: included.map((p) => `${p} ${delays[p].effective}`).join(' · '), layer: 'C1', values: { weeks: ws.map((x) => ({ joined5: x.joined5, leavers: x.leavers })) } });
      }
    }
  }
  // D-01
  for (const r of Object.values(delays)) {
    if (r.status === 'UNKNOWN' || r.expired) {
      cards.push({ rule: 'D-01', key: `D-01:${r.platform}:${r.stream_path}`, subject: `${r.platform} (${r.stream_path})`, evidence: r.status === 'UNKNOWN' ? '지연 레지스터 UNKNOWN: 이 경로의 경계 유지율을 산출하지 않음' : `지연 측정 만료 (유효 기한 ${r.valid_until})`, sample: '—', period: `기준일 ${asOf}`, confidence: '—', delay: r.effective, layer: '—', values: { status: r.status, expired: r.expired } });
    }
  }
  // D-02
  const u = await unclassified(db, scope, last7, period.to);
  if (u.share > 0.05) {
    cards.push({ rule: 'D-02', key: 'D-02', subject: '편성 이력', evidence: `미분류 재생 비율 ${(u.share * 100).toFixed(1)}% (기준 5%)`, sample: `미분류 ${u.hours.toFixed(0)}h / 전체 ${u.total.toFixed(0)}h · 최다 ${u.top || '—'}`, period: periodLabel(last7, period.to), confidence: '—', delay: '—', layer: 'C1', values: { share: r4(u.share) } });
  }
  const fired = new Set(cards.map((c) => c.rule));
  return { rules: RULES.map((r) => ({ ...r, fired: fired.has(r.id) })), cards: cards.map((c) => ({ ...c, title: RULES.find((r) => r.id === c.rule).title, recommendation: `검토 권고: ${RULES.find((r) => r.id === c.rule).advice}` })) };
}

async function unclassified(db, scope, from, to) {
  const { results } = await db.prepare(`SELECT ${DAYKEY} AS d, SUM(r.played_ms) played, SUM(CASE WHEN EXISTS (SELECT 1 FROM schedule s WHERE s.channel = r.channel AND r.bucket >= s.starts_at AND r.bucket < s.ends_at) THEN 0 ELSE r.played_ms END) unc
    FROM report_15m r WHERE (r.source_id || '|' || r.channel) IN (SELECT value FROM json_each(?1)) AND r.channel IN (SELECT value FROM json_each(?2)) AND r.bucket >= ?3 AND r.bucket < ?4 GROUP BY d`)
    .bind(JSON.stringify(scope.pairs), JSON.stringify(scope.channels), from, to).all();
  const total = (results || []).reduce((a, r) => a + r.played, 0); const unc = (results || []).reduce((a, r) => a + r.unc, 0);
  const top = (results || []).filter((r) => r.unc > 0).sort((a, b) => b.unc - a.unc)[0];
  return { share: total ? unc / total : 0, hours: unc / 3.6e6, total: total / 3.6e6, top: top ? `${kstDate(top.d * DAY - KST)}(${DOW_KO[dow(kstDate(top.d * DAY - KST))]})` : null };
}

async function dailyMetric(db, scope, from, to, platform) {
  const rows = await rows15(db, scope, from, to, `${DAYKEY} AS d`, 'AND platform = ?5', [platform]);
  return { start_success: rows.map((r) => r.starts / r.attempts), buffering_ratio: rows.map((r) => r.buffering_ms / (r.played_ms + r.buffering_ms)), days: rows.length };
}

// ---------- 리포트 ----------
const notAvailable = (reason) => ({ status: 'NOT_AVAILABLE', reason });

export async function buildInsight(name, { db, scope, cfg, role, q, asOf, tenantLabel }) {
  if (!REPORTS.includes(name)) return { status: 404, body: { error: 'unknown_report' } };
  if (name === 'governance' && role !== 'admin') return { status: 403, body: { error: 'forbidden' } };
  const period = parsePeriod(q, asOf);
  if (!period) return { status: 400, body: { error: 'bad_period' } };
  const reg = await delayRegister(db, scope); const delays = delayInfo(reg, asOf);
  const state = await db.prepare("SELECT watermark_minute, last_run_at FROM merge_state WHERE name = 'rollup'").first();
  const health = await db.prepare("SELECT ok, checked_at, expected, healthy, detail FROM merge_health WHERE name = 'rollup'").first();
  const meta = {
    demo: cfg.demo, banner: cfg.demo ? 'DEMO / 가상 데이터 — 실제 방송사·청취 데이터 아님' : null,
    tenant: tenantLabel, channels: scope.channels,
    period: period.label, definitions_version: DEFINITIONS_VERSION, schema_version: '3.1',
    coverage: '관측·동의된 디지털 플레이어 범위(고유 인원·전국 지표 아님)',
    quality: {
      watermark: state ? new Date(state.watermark_minute * 1000).toISOString() : null, merged_at: state ? new Date(state.last_run_at).toISOString() : null,
      // 마지막 merge 점검이 실패했으면 리포트는 그 전 완전한 상태 그대로이며, 화면에 경고를 띄운다
      merge_health: health ? { ok: !!health.ok, checked_at: new Date(health.checked_at).toISOString(), shards: `${health.healthy}/${health.expected}`, detail: health.detail } : null
    },
    delay: Object.values(delays).map((d) => `${d.platform} ${d.effective}${d.expired ? '(만료)' : ''}`).join(' · ') || '레지스터 없음',
    generated_for: asOf
  };
  const platformsAll = [...new Set([...Object.keys(delays), ...(await rows15(db, scope, period.from, period.to, 'platform')).map((r) => r.platform)])];
  const last7 = period.to - 7 * DAY;
  let data;
  if (name === 'overview') {
    const cur = (await rows15(db, scope, last7, period.to, null))[0] || {};
    const prev = (await rows15(db, scope, last7 - 7 * DAY, last7, null))[0] || {};
    const all = (await rows15(db, scope, period.from, period.to, null))[0] || {};
    const lastDay = kstDate(period.to - DAY);
    const curve = await rows15(db, scope, period.to - DAY, period.to, 'bucket');
    const prevCurve = new Map((await rows15(db, scope, period.to - 8 * DAY, period.to - 7 * DAY, 'bucket')).map((r) => [r.bucket + 7 * DAY, r.played_ms]));
    const diag = await runDiagnostics(db, scope, period, asOf);
    const dRules = diag.cards.filter((c) => c.rule.startsWith('D-')).length;
    const age = state ? period.to - state.watermark_minute : Infinity;
    data = {
      kpis: {
        weekly_c1_hours: +(cur.played_ms / 3.6e6 || 0).toFixed(0), prev_week_c1_hours: +(prev.played_ms / 3.6e6 || 0).toFixed(0),
        wow_change: r4(ratio((cur.played_ms || 0) - (prev.played_ms || 0), prev.played_ms || 0)),
        avg_concurrent: +((cur.played_ms || 0) / 1000 / (7 * DAY)).toFixed(1),
        start_success: r4(ratio(all.starts, all.attempts)), attempts: all.attempts || 0,
        buffering_ratio: r4(ratio(all.buffering_ms, all.played_ms + all.buffering_ms)),
        data_status: (health && !health.ok) || age > 2 * 3600 ? '경고' : dRules ? '주의' : '정상',
        data_status_reason: health && !health.ok ? `merge 중단(shard ${health.healthy}/${health.expected}): 마지막 완전한 집계 표시 중` : age > 2 * 3600 ? 'watermark 지연' : dRules ? `데이터 진단 ${dRules}건` : ''
      },
      curve: { date: lastDay, points: curve.map((r) => ({ t: kstHHMM(r.bucket), v: +(r.played_ms / 900_000).toFixed(1), prev: prevCurve.has(r.bucket) ? +(prevCurve.get(r.bucket) / 900_000).toFixed(1) : null })) },
      boundaries: (await boundariesOn(db, scope, lastDay)).map((s) => ({ time: kstHHMM(s.starts_at), title: s.title })),
      delay_shift: Object.values(delays).filter((d) => d.effective !== 'UNKNOWN').map((d) => ({ platform: d.platform, delay_sec: d.delay_sec, status: d.effective })),
      diagnostics: { count: diag.cards.length, keys: diag.cards.map((c) => c.key) },
      card_meta: { layer: 'C1', path: 'L3', delay: '보정 전 (토글로 보정 후 경계선 표시)' }
    };
  } else if (name === 'programs') {
    const p = q.get('platform') || 'all';
    if (p !== 'all' && !platformsAll.includes(p)) return { status: 400, body: { error: 'bad_platform' } };
    const d = q.get('dow');
    if (d != null && d !== '' && !/^[0-6]$/.test(d)) return { status: 400, body: { error: 'bad_dow' } };
    let date = kstDate(period.to - DAY);
    if (d != null && d !== '') while (dow(date) !== Number(d)) date = shiftDate(date, -1);
    data = { date, dow: DOW_KO[dow(date)], platform: p, platforms: platformsAll, rows: await programTable(db, scope, date, p, delays, platformsAll), note: '기기 안에서 판정한 건수를 합산한 값입니다. 개인을 식별하거나 추적하지 않습니다.', rule: '합산 R5는 지연 UNKNOWN 플랫폼을 제외하고, 신뢰도는 포함 플랫폼 중 최저값', card_meta: { layer: 'C1', path: 'L3' } };
  } else if (name === 'qoe') {
    const byClient = await rows15(db, scope, period.from, period.to, 'platform, client');
    const byPlatform = await rows15(db, scope, period.from, period.to, 'platform');
    const hp = q.get('platform') || 'all';
    if (hp !== 'all' && !platformsAll.includes(hp)) return { status: 400, body: { error: 'bad_platform' } };
    const heat = await rows15(db, scope, last7, period.to, `${DAYKEY} AS d, ${HOURKEY} AS h`, hp === 'all' ? '' : 'AND platform = ?5', hp === 'all' ? [] : [hp]);
    data = {
      by_platform: byPlatform.map((r) => ({ platform: r.platform, ...qoeOf(r) })),
      by_client: byClient.map((r) => ({ platform: r.platform, client: r.client, ...qoeOf(r) })),
      heatmap: { platform: hp, cells: heat.map((c) => ({ date: kstDate(c.d * DAY - KST), hour: c.h, ratio: r4(ratio(c.buffering_ms, c.played_ms + c.buffering_ms)), attempts: c.attempts })) },
      card_meta: { layer: 'C1', path: 'L3' }
    };
  } else if (name === 'diagnostics') {
    data = { ...(await runDiagnostics(db, scope, period, asOf)), note: '규칙 기반 v0. "검토 권고"이며 원인 확정이 아닙니다. 임계값은 읽기 전용입니다.' };
  } else if (name === 'compare') {
    const { results: evs } = await db.prepare(`SELECT * FROM change_events WHERE ${CHSCOPE} ORDER BY at`).bind(JSON.stringify(scope.channels)).all();
    const id = q.get('change') || (evs[0] && evs[0].change_id);
    const ev = (evs || []).find((e) => e.change_id === id);
    if (!ev) data = { events: [], status: 'NO_EVENTS' };
    else {
      const w = ev.window_days * DAY; const preF = ev.at - w; const postT = ev.at + w;
      const seed = hashSeed(ev.change_id);
      const out = {};
      for (const role2 of ['treated', 'control']) {
        const platform = role2 === 'treated' ? ev.treated_platform : ev.control_platform;
        const pre = await dailyMetric(db, scope, preF, ev.at, platform); const post = await dailyMetric(db, scope, ev.at, postT, platform);
        out[role2] = { platform, metrics: ['start_success', 'buffering_ratio'].map((m) => {
          const ci = bootstrapDiff(pre[m], post[m], { seed: seed + (m === 'start_success' ? 1 : 2) + (role2 === 'control' ? 10 : 0) });
          return { metric: m, before: r4(mean(pre[m])), after: r4(mean(post[m])), diff: r4(mean(post[m]) - mean(pre[m])), ci_lo: r4(ci.lo), ci_hi: r4(ci.hi), excludes_zero: ci.lo > 0 || ci.hi < 0, days: [pre.days, post.days] };
        }) };
      }
      const warnings = out.control.metrics.filter((c) => {
        const t = out.treated.metrics.find((x) => x.metric === c.metric);
        return c.excludes_zero && Math.sign(c.diff) === Math.sign(t.diff);
      }).map((c) => `대조군(${ev.control_platform})의 ${c.metric}도 같은 방향으로 유의하게 변함: 공통 요인 가능성 검토`);
      const { results: conf } = await db.prepare(`SELECT at, note FROM confounders WHERE ${CHSCOPE} AND at >= ?2 AND at < ?3 ORDER BY at`).bind(JSON.stringify(scope.channels), preF, postT).all();
      data = { events: evs.map((e) => ({ change_id: e.change_id, title: e.title, date: kstDate(e.at) })), event: { ...ev, date: kstDate(ev.at) }, window: { before: `${kstDate(preF)} ~ ${kstDate(ev.at - DAY)}`, after: `${kstDate(ev.at)} ~ ${kstDate(postT - DAY)}` }, method: { bootstrap: '일 단위 재표본, 1,000회, 시드 고정', seed }, ...out, warnings, confounders: (conf || []).map((c) => ({ date: kstDate(c.at), note: c.note })), title: '변경 전후 차이', card_meta: { layer: 'C1', path: 'L3' } };
    }
  } else if (name === 'quality') {
    // 고객은 자기 source의 수신 통계만 본다. 어느 source인지 알 수 없는 거절('_unattributed')은 관리자에게만 보인다.
    const ingSources = role === 'admin' ? [...scope.sources, '_unattributed'] : scope.sources;
    const { results: ing } = await db.prepare('SELECT outcome, SUM(n) n FROM ingest_stats WHERE minute >= ?1 AND minute < ?2 AND source_id IN (SELECT value FROM json_each(?3)) GROUP BY outcome ORDER BY outcome').bind(period.from, period.to, JSON.stringify(ingSources)).all();
    const get = (k) => (ing || []).filter((r) => r.outcome === k).reduce((a, r) => a + r.n, 0);
    const accepted = get('accepted');
    const cur = (await rows15(db, scope, last7, period.to, null))[0] || {};
    const { results: c0 } = await db.prepare(`SELECT SUM(connected_ms) ms FROM connection_15m WHERE ${CHSCOPE} AND bucket >= ?2 AND bucket < ?3`).bind(JSON.stringify(scope.channels), last7, period.to).all();
    const h = (ms) => +((ms || 0) / 3.6e6).toFixed(0);
    const { results: rec } = await db.prepare(`SELECT * FROM reconciliation WHERE ${CHSCOPE} ORDER BY rec_id`).bind(JSON.stringify(scope.channels)).all();
    const u = await unclassified(db, scope, last7, period.to);
    data = {
      pipeline: { accepted, duplicate: get('duplicate'), late_accepted: get('late_accepted'), late_ratio: r4(ratio(get('late_accepted'), accepted)), rejected: (ing || []).filter((r) => r.outcome.startsWith('rejected:')).map((r) => ({ reason: r.outcome.slice(9), n: r.n })), watermark: meta.quality.watermark, definitions_version: DEFINITIONS_VERSION, unclassified_share: r4(u.share) },
      delay_register: Object.values(delays).map((d) => ({ platform: d.platform, stream_path: d.stream_path, status: d.status, delay_sec: d.delay_sec, uncertainty_sec: d.uncertainty_sec, method: d.method, measured_at: d.measured_at, valid_until: d.valid_until, expired: d.expired, highlight: d.status === 'UNKNOWN' || d.expired })),
      layers: { period: `${kstDate(last7)} ~ ${kstDate(period.to - DAY)}`, c0_hours: c0 && c0[0] && c0[0].ms ? h(c0[0].ms) : null, c1_hours: h(cur.played_ms), c2_hours: h((cur.played_ms || 0) - (cur.muted_ms || 0) - (cur.idle_long_ms || 0)), idle_long_hours: h(cur.idle_long_ms), muted_hours: h(cur.muted_ms), c1_excl_idle_long_hours: h((cur.played_ms || 0) - (cur.idle_long_ms || 0)), note: 'C0는 서버 로그(L1)에서만 나옴. C3(사람의 청취)는 측정하지 않음' },
      reconciliation: (rec || []).map((r) => {
        const diff = (r.sdk_value - r.server_value) / r.server_value;
        const conds = { population: !!r.same_population, period: !!r.same_period, definition: !!r.same_definition };
        const verdict = !(conds.population && conds.period && conds.definition) ? '판정 불가' : Math.abs(diff) <= 0.05 ? '합격' : '불합격';
        return { rec_id: r.rec_id, label: r.label, sdk_value: r.sdk_value, server_value: r.server_value, unit: r.unit, diff: r4(diff), conditions: conds, verdict, decomposition: JSON.parse(r.decomposition), note: r.note };
      }),
      card_meta: { layer: 'C0/C1/C2', path: 'L1/L3' }
    };
  } else if (name === 'paths') {
    const { results } = await db.prepare(`SELECT question, path, value, label, caveat FROM path_compare WHERE ${CHSCOPE} ORDER BY question, path`).bind(JSON.stringify(scope.channels)).all();
    const qs = { boundary_0800: '08:00 경계 유지', start_success: '시작 성공률' };
    data = {
      questions: Object.entries(qs).map(([k, label]) => ({ question: k, label, paths: (results || []).filter((r) => r.question === k) })).filter((x) => x.paths.length),
      unanswerable: [
        { question: '경계 직후 빠져나간 재생과 새로 들어온 재생을 나눠 보기', paths: 'L1 불가 (연결 수 순변화만 보임)' },
        { question: '브라우저별 시작 실패율', paths: 'L1 불가 (서버에 실패한 시도가 남지 않음)' },
        { question: '첫 소리까지 걸린 시간 분포', paths: 'L1 불가 · L2는 heartbeat·시각 정밀도에 따라 근사' },
        { question: '음소거·4시간 이상 무조작 재생 분리', paths: 'L1·L2 불가 (기기 상태 필요)' }
      ],
      method: '같은 합성 세션을 L3 기기 내 경계 판정과 L2 변환기(heartbeat 없음, stop 일부 누락)로 계산. L1은 서버 연결 수 순변화(NF)',
      card_meta: { layer: 'C0/C1', path: 'L1/L2/L3' }
    };
  } else if (name === 'governance') {
    data = {
      flags: { demo: cfg.demo, collection: cfg.collection, portal: cfg.portal, export: cfg.exportEnabled, commercial: cfg.commercial, campaign: cfg.campaign },
      blocked_channels: [...cfg.blocked],
      sources: scope.sources.map((id) => { const s = (cfg.sources || {})[id] || {}; return { id, platforms: s.platforms, channels: Object.entries(s.channels || {}).filter(([ch]) => scope.channels.includes(ch)).map(([ch, c]) => ({ channel: ch, collection: c.collection === true, dashboard: c.dashboard === true, campaign: c.campaign === true, cross_compare: c.cross_compare === true, rights_until: c.rights_until || null, blocked: cfg.blocked.has(ch) })) }; }),
      note: '플래그는 권리 레지스터(ALLOWED 값)에서만 생성된다. third_party_sale은 정책상 항상 꺼짐. 계약서·연락처는 저장소에 두지 않고 문서 ID만 기록'
    };
  } else if (name === 'live') data = notAvailable('1분 실시간 화면은 v0.2 데모 범위 밖');
  else if (name === 'switches') data = notAvailable('채널 전환 집계 없음. 고객 간 제공 권한 필요');
  else if (name === 'campaigns') data = notAvailable(cfg.campaign ? '공식 as-run 광고 로그 미연동' : 'AUDIENCE_CAMPAIGN_ENABLED=false');
  return { status: 200, body: { report: name, meta, data } };
}
