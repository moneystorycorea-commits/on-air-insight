// On-Air Insight 데모 PWA (P8 S1~S7). 가상 데이터 전용.
// - 서버가 계산한 값만 그린다(화면에서 지표를 새로 만들지 않음). 데이터는 메모리에만 두고, 테넌트·역할을 바꾸면 모두 버린다(A9).
// - S4 상태 변경과 감사 기록만 이 기기 localStorage에 테넌트별로 둔다(데모 범위).
// - DOM은 textContent로만 채운다(서버 문자열을 HTML로 해석하지 않음).
const BANNER = 'DEMO / 가상 데이터 — 실제 방송사·청취 데이터 아님';
const NA_TABS = ['live', 'switches', 'campaigns'];
const STATUSES = ['검토 대기', '조치함', '보류', '해당 없음'];
const $ = (s) => document.querySelector(s);
const panel = $('#panel');
let state = null;
state = fresh();

function fresh(role = 'customer', tenant = 'onair_a') {
  return { role, tenant, token: null, exp: 0, cache: new Map(), tab: 'overview', gen: (state ? state.gen : 0) + 1 };
}

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const NS = 'http://www.w3.org/2000/svg';
function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const c of kids) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
const pct = (x, d = 1) => (x == null ? '—' : `${(x * 100).toFixed(d)}%`);
const pp = (x) => (x == null ? '—' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%p`);
const num = (x) => (x == null ? '—' : Number(x).toLocaleString('ko-KR'));
const kst = (iso) => (iso ? `${new Date(Date.parse(iso) + 9 * 3600_000).toISOString().slice(5, 16).replace('T', ' ')} KST` : '—');
const sec = (ms) => (ms == null ? '—' : `${(ms / 1000).toFixed(1)}초`);

async function getToken() {
  const now = Math.floor(Date.now() / 1000);
  if (state.token && state.exp - 30 > now) return state.token;
  const r = await fetch(`/demo-token?role=${encodeURIComponent(state.role)}&tenant=${encodeURIComponent(state.tenant)}`, { cache: 'no-store' });
  if (!r.ok) throw new Error(`token ${r.status}`);
  const j = await r.json();
  state.token = j.t; state.exp = j.exp;
  return j.t;
}

async function api(name, params = {}) {
  const q = new URLSearchParams();
  if ($('#from').value) q.set('from', $('#from').value);
  if ($('#to').value) q.set('to', $('#to').value);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') q.set(k, v);
  const key = `${name}?${q}`;
  if (state.cache.has(key)) return state.cache.get(key);
  const gen = state.gen;
  const r = await fetch(`/api/v3/reports/${name}?${q}`, { headers: { Authorization: `Bearer ${await getToken()}` }, cache: 'no-store' });
  const body = await r.json().catch(() => ({}));
  if (gen !== state.gen) throw new Error('stale'); // 전환 중 도착한 이전 테넌트 응답은 버린다
  const out = { status: r.status, body };
  if (r.ok) state.cache.set(key, out);
  return out;
}

// ---------- 공통 요소 ----------
let lastMeta = null;
function metaLine(metric, cm = {}) {
  const m = lastMeta || {};
  const p = m.period ? `${m.period.from}~${m.period.to} KST` : '';
  const mh = m.quality && m.quality.merge_health;
  const q = mh && !mh.ok ? `품질: merge 중단(shard ${mh.shards}), 마지막 완전한 집계` : m.quality && m.quality.watermark ? `품질: ${kst(m.quality.watermark)}까지 확정` : '품질: —';
  return h('div', { class: 'meta-line' }, [metric, `정의 ${m.definitions_version || ''}`, p, `계층 ${cm.layer || '—'}`, `경로 ${cm.path || '—'}`, '관측 범위: 동의된 디지털 플레이어', q, `지연: ${cm.delay || m.delay || '—'}`].join(' · '));
}
function card(title, metric, cm, ...body) {
  return h('section', { class: 'card' }, h('h3', {}, title), ...body, metaLine(metric, cm));
}
function kpi(k, v, sub) { return h('div', { class: 'card' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v), sub ? h('div', { class: 'note' }, sub) : null); }

function table(cols, rows, { csvName, rowClass, wrap } = {}) {
  const t = h('table', { class: wrap ? 'resp wrap' : 'resp' },
    h('thead', {}, h('tr', {}, cols.map((c) => h('th', { scope: 'col' }, c.label)))),
    h('tbody', {}, rows.map((r) => h('tr', { class: rowClass ? rowClass(r) : null }, cols.map((c) => h('td', { 'data-label': c.label }, c.fmt ? c.fmt(r) : r[c.key]))))));
  const box = h('div', { class: 'tablewrap' }, t);
  if (!csvName) return box;
  return h('div', {}, box, h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', 'data-csv': csvName, onclick: () => downloadCsv(csvName, cols, rows) }, 'CSV 내보내기 (DEMO 표시 포함)')));
}
function csvCell(v) { const x = v == null ? '' : String(v); return /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; }
function downloadCsv(name, cols, rows) {
  const m = lastMeta || {};
  const lines = [`# ${BANNER}`, `# ${m.tenant || ''} · 정의 ${m.definitions_version || ''} · 기간 ${m.period ? `${m.period.from}~${m.period.to} KST` : ''}`, cols.map((c) => csvCell(c.label)).join(',')];
  for (const r of rows) lines.push(cols.map((c) => csvCell(c.fmt ? c.fmt(r) : r[c.key])).join(','));
  const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `DEMO_${name}.csv` });
  document.body.append(a); a.click(); a.remove();
}

// ---------- 화면 ----------
const views = {
  overview(d) {
    const k = d.kpis;
    const statusCls = k.data_status === '정상' ? 'status-ok' : 'status-warn';
    const out = [
      h('div', { class: 'cards' },
        kpi('주간 재생 시간 (C1)', `${num(k.weekly_c1_hours)}h`, `전주 ${num(k.prev_week_c1_hours)}h · ${k.wow_change >= 0 ? '+' : ''}${pct(k.wow_change)}`),
        kpi('평균 동시 재생', num(k.avg_concurrent), '최근 7일'),
        kpi('시작 성공률', pct(k.start_success), `시도 ${num(k.attempts)}회`),
        kpi('버퍼링 비율', pct(k.buffering_ratio, 2)),
        h('div', { class: 'card' }, h('div', { class: 'k' }, '데이터 상태'), h('div', { class: `v ${statusCls}` }, k.data_status), h('div', { class: 'note' }, k.data_status_reason || '')),
        h('div', { class: 'card' }, h('div', { class: 'k' }, '자동 진단'), h('button', { class: 'btn', type: 'button', onclick: () => select('diagnostics') }, `검토 대기 ${pendingCount(d.diagnostics.keys)}건 보기 →`)))
    ];
    const toggle = h('input', { type: 'checkbox', id: 'delayFix' });
    const holder = h('div');
    const draw = () => { holder.replaceChildren(curveSvg(d, toggle.checked)); };
    toggle.addEventListener('change', draw); draw();
    out.push(card(`${d.curve.date} 15분 평균 동시 재생`, '평균 동시 재생(15분)', d.card_meta,
      h('div', { class: 'row' }, h('label', { class: 'row' }, toggle, '지연 보정 후 경계선 (web·android 레지스터 값)')),
      holder,
      h('div', { class: 'note' }, '실선: 오늘 · 점선: 전주 같은 요일 · 세로선: 편성 경계(프로그램 시작)')));
    return out;
  },
  programs(d) {
    const pick = h('select', { 'aria-label': '플랫폼 필터' }, ['all', ...d.platforms].map((p) => h('option', { value: p, selected: p === d.platform }, p === 'all' ? '전체(지연 UNKNOWN 제외)' : p)));
    const dw = h('select', { 'aria-label': '요일 필터' }, h('option', { value: '' }, '최근 날짜'), ['일', '월', '화', '수', '목', '금', '토'].map((x, i) => h('option', { value: String(i), selected: String(i) === state.dow }, `${x}요일`)));
    const reload = () => { state.platform = pick.value; state.dow = dw.value; render(); };
    pick.addEventListener('change', reload); dw.addEventListener('change', reload);
    const fmtR5 = (r) => (r.status === 'NOT_COMPUTED' ? '산출 안 함' : r.status === 'SPARSE' ? '표본 부족(병합 권장)' : r.r5 == null ? '—' : r.r5.toFixed(2));
    return [
      h('div', { class: 'row' }, h('label', {}, '플랫폼 ', pick), h('label', {}, '요일 ', dw)),
      card(`${d.date}(${d.dow}) 편성 경계`, '경계 유지율 R5·신규 진입 J5', { ...d.card_meta, delay: d.rows[0] ? d.rows[0].delay_status : '—' },
        r5Bars(d.rows),
        table([
          { label: '경계', fmt: (r) => `${r.time} ${r.title}` },
          { label: 'P(b)', fmt: (r) => (r.p == null ? '—' : num(r.p)) },
          { label: '유지', fmt: (r) => (r.retained5 == null ? '—' : num(r.retained5)) },
          { label: 'R5', fmt: fmtR5 },
          { label: 'J5', fmt: (r) => (r.joined5 == null ? '—' : num(r.joined5)) },
          { label: '이탈', fmt: (r) => (r.leavers == null ? '—' : num(r.leavers)) },
          { label: '4주 같은 요일 평균', fmt: (r) => (r.r5_4w_avg == null ? '—' : r.r5_4w_avg.toFixed(2)) },
          { label: '차이', fmt: (r) => (r.diff == null ? '—' : pp(r.diff)) },
          { label: '지연 상태', key: 'delay_status' },
          { label: '신뢰도', key: 'confidence' }
        ], d.rows, { csvName: 'programs', rowClass: (r) => (r.status === 'OK' ? null : 'sparse') }),
        h('p', { class: 'note' }, d.note), h('p', { class: 'note' }, d.rule))
    ];
  },
  qoe(d) {
    const cols = [
      { label: '플랫폼·브라우저', fmt: (r) => (r.client ? `${r.platform} · ${r.client}` : r.platform) },
      { label: '시작 성공률', fmt: (r) => pct(r.start_success) },
      { label: '시도', fmt: (r) => num(r.attempts) },
      { label: '첫 소리 p50', fmt: (r) => sec(r.fs_p50_ms) },
      { label: '첫 소리 p95', fmt: (r) => sec(r.fs_p95_ms) },
      { label: '버퍼링 비율', fmt: (r) => pct(r.buffering_ratio, 2) },
      { label: '재연결 성공', fmt: (r) => (r.reconnect_success === 'NOT_AVAILABLE' ? `NOT_AVAILABLE (${r.reconnect_note})` : pct(r.reconnect_success)) }
    ];
    return [
      card('플랫폼별 재생 품질', '시작 성공률·첫 소리 지연·버퍼링·재연결', d.card_meta, table(cols, d.by_platform, { csvName: 'qoe_platform' })),
      card('브라우저별 재생 품질', '시작 성공률·첫 소리 지연·버퍼링·재연결', d.card_meta, table(cols, d.by_client, { csvName: 'qoe_client' })),
      card('시간대별 버퍼링 (최근 7일 × 24시간)', '버퍼링 비율', d.card_meta, heatmap(d.heatmap.cells), h('p', { class: 'note' }, '! 표시: 7일 중앙값의 2배 이상. 칸에 마우스를 올리면 값과 시도 수가 보입니다.'))
    ];
  },
  diagnostics(d) {
    const st = loadDiag();
    const out = [h('p', { class: 'note' }, d.note)];
    out.push(card('규칙과 임계값 (읽기 전용)', '진단 규칙 v0', { layer: 'C1', path: 'L3' }, table([
      { label: '규칙', key: 'id' }, { label: '진단', key: 'title' }, { label: '조건', key: 'threshold' }, { label: '평가 기간', key: 'window' }, { label: '결과', fmt: (r) => (r.fired ? '발동' : '해당 없음') }
    ], d.rules, { wrap: true })));
    for (const c of d.cards) {
      const cur = st[c.key] || { status: STATUSES[0], memo: '', log: [] };
      const sel = h('select', { 'aria-label': `${c.rule} 상태` }, STATUSES.map((x) => h('option', { selected: x === cur.status }, x)));
      const memo = h('textarea', { rows: 2, 'aria-label': `${c.rule} 담당 메모`, placeholder: '담당 메모' }, cur.memo || '');
      const log = h('ol', { class: 'audit' }, (cur.log || []).map((l) => h('li', {}, l)));
      const save = () => {
        const all = loadDiag(); const prev = all[c.key] || { status: STATUSES[0], log: [] };
        const entry = `${new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false })} ${state.role}: ${prev.status} → ${sel.value}${memo.value ? ` (메모 ${memo.value.length}자)` : ''}`;
        all[c.key] = { status: sel.value, memo: memo.value, log: [...(prev.log || []), entry].slice(-20) };
        saveDiag(all); log.append(h('li', {}, entry)); updateBadge();
      };
      sel.addEventListener('change', save); memo.addEventListener('change', save);
      out.push(h('section', { class: 'card diag', 'data-rule': c.rule },
        h('h3', {}, `${c.rule} · ${c.title} — ${c.subject}`),
        h('dl', {},
          h('dt', {}, '근거 수치'), h('dd', {}, c.evidence),
          h('dt', {}, '표본'), h('dd', {}, c.sample),
          h('dt', {}, '기간'), h('dd', {}, c.period),
          h('dt', {}, '신뢰도'), h('dd', {}, c.confidence),
          h('dt', {}, '지연 상태'), h('dd', {}, c.delay),
          h('dt', {}, '권고'), h('dd', {}, c.recommendation)),
        h('div', { class: 'row' }, h('label', {}, '상태 ', sel), memo),
        log, metaLine(`진단 ${c.rule}`, { layer: c.layer, path: 'L3', delay: c.delay })));
    }
    return out;
  },
  compare(d) {
    if (d.status === 'NO_EVENTS') return [h('div', { class: 'na' }, '등록된 변경 이벤트가 없습니다.')];
    const pick = h('select', { 'aria-label': '변경 이벤트' }, d.events.map((e) => h('option', { value: e.change_id, selected: e.change_id === d.event.change_id }, `${e.date} ${e.title}`)));
    pick.addEventListener('change', () => { state.change = pick.value; render(); });
    const label = { start_success: '시작 성공률', buffering_ratio: '버퍼링 비율' };
    const rows = [];
    for (const role of ['treated', 'control']) for (const m of d[role].metrics) rows.push({ role, platform: d[role].platform, ...m });
    return [
      h('div', { class: 'row' }, h('label', {}, '변경 이벤트 ', pick)),
      h('h2', {}, `${d.title}: ${d.event.title}`),
      h('p', { class: 'note' }, `전 ${d.window.before} · 후 ${d.window.after} (각 14일, 같은 요일 구성) · ${d.method.bootstrap} (시드 ${d.method.seed})`),
      ...['start_success', 'buffering_ratio'].map((m) => card(label[m], label[m], d.card_meta, dumbbell(rows.filter((r) => r.metric === m), m))),
      card('전후 차이와 95% 구간', '변경 전후 차이', d.card_meta, table([
        { label: '구분', fmt: (r) => `${r.role === 'treated' ? '대상' : '대조군'} ${r.platform}` },
        { label: '지표', fmt: (r) => label[r.metric] },
        { label: '전', fmt: (r) => pct(r.before, 2) }, { label: '후', fmt: (r) => pct(r.after, 2) },
        { label: '차이', fmt: (r) => pp(r.diff) },
        { label: '95% 구간', fmt: (r) => `${pp(r.ci_lo)} ~ ${pp(r.ci_hi)}` },
        { label: '0 포함', fmt: (r) => (r.excludes_zero ? '아니오' : '예') }
      ], rows, { csvName: 'compare' })),
      d.warnings.length ? h('div', { class: 'card status-warn', role: 'alert' }, d.warnings.join(' / ')) : h('p', { class: 'note' }, '대조군 경고 없음: 대조군 구간이 0을 포함하거나 방향이 다릅니다. 원인을 확정하는 결과는 아닙니다.'),
      card('혼재 요인 메모', '혼재 요인', d.card_meta, d.confounders.length ? h('ul', {}, d.confounders.map((c) => h('li', {}, `${c.date} ${c.note}`))) : h('p', { class: 'note' }, '없음'))
    ];
  },
  quality(d) {
    const p = d.pipeline; const L = d.layers;
    return [
      h('div', { class: 'cards' },
        kpi('수신 배치', num(p.accepted)), kpi('중복 제거', num(p.duplicate)), kpi('지연 도착 비율', pct(p.late_ratio)),
        kpi('미분류 재생 비율', pct(p.unclassified_share), '최근 7일'), kpi('정의 버전', p.definitions_version), kpi('watermark', kst(p.watermark))),
      card('거절 사유', '수집 파이프라인 카운터', { layer: '—', path: 'L3' }, table([{ label: '사유', key: 'reason' }, { label: '건수', fmt: (r) => num(r.n) }], p.rejected)),
      card('지연 레지스터', '방송 지연', { layer: '—', path: '—' }, table([
        { label: '플랫폼', fmt: (r) => `${r.platform} (${r.stream_path})` },
        { label: '상태', fmt: (r) => `${r.highlight ? '▲ ' : ''}${r.status}${r.expired ? ' (만료)' : ''}` },
        { label: '지연', fmt: (r) => (r.delay_sec == null ? '—' : `${r.delay_sec}초`) },
        { label: '오차', fmt: (r) => (r.uncertainty_sec == null ? '—' : `±${r.uncertainty_sec}초`) },
        { label: '방법', fmt: (r) => r.method || '—' }, { label: '측정일', fmt: (r) => r.measured_at || '—' }, { label: '유효 기한', fmt: (r) => r.valid_until || '—' }
      ], d.delay_register, { csvName: 'delay_register', rowClass: (r) => (r.highlight ? 'hl' : null) })),
      card(`측정 계층 (${L.period})`, '연결 C0 · 재생 C1 · 가청 후보 C2 · 4시간 이상 무조작 재생', d.card_meta, layerBars(L), h('p', { class: 'note' }, `${L.note}. idle_long 포함 C1 ${num(L.c1_hours)}h / 제외 ${num(L.c1_excl_idle_long_hours)}h`)),
      ...d.reconciliation.map((r) => card(r.label, '서버 로그 대조', d.card_meta,
        h('div', { class: `v ${r.verdict === '합격' ? 'status-ok' : r.verdict === '판정 불가' ? 'status-na' : 'status-warn'}` }, r.verdict),
        h('p', {}, `SDK ${num(r.sdk_value)} vs 서버 ${num(r.server_value)} (${r.unit}) · 차이 ${pct(r.diff)}`),
        h('ul', { class: 'note' }, Object.entries({ population: '같은 모집단', period: '같은 기간', definition: '같은 정의' }).map(([k, lab]) => h('li', {}, `${r.conditions[k] ? '✓' : '✗'} ${lab}`))),
        decompBars(r.decomposition), h('p', { class: 'note' }, r.note)))
    ];
  },
  paths(d) {
    return [
      h('p', { class: 'note' }, d.method),
      ...d.questions.map((q) => card(q.label, q.label, d.card_meta, table([
        { label: '경로', fmt: (r) => ({ L1: 'L1 집계 로그', L2: 'L2 기존 이벤트', L3: 'L3 SDK' }[r.path]) },
        { label: '값', key: 'label' }, { label: '표시', key: 'caveat' }
      ], q.paths))),
      card('현재 로그로 답할 수 없는 질문 (예시)', '도입 경로', d.card_meta, table([{ label: '질문', key: 'question' }, { label: '경로별', key: 'paths' }], d.unanswerable))
    ];
  },
  governance(d) {
    const rows = d.sources.flatMap((s) => s.channels.map((c) => ({ source: s.id, ...c })));
    const yn = (x) => (x ? '켜짐' : '꺼짐');
    return [
      card('서버 플래그', '운영 플래그', {}, table([{ label: '플래그', key: 'k' }, { label: '값', fmt: (r) => yn(r.v) }], Object.entries(d.flags).map(([k, v]) => ({ k, v })))),
      card('채널 권리 (레지스터에서 생성)', '권리 플래그', {}, table([
        { label: '채널', fmt: (r) => `${r.channel} (${r.source})` }, { label: '수집', fmt: (r) => yn(r.collection) }, { label: '대시보드', fmt: (r) => yn(r.dashboard) },
        { label: '캠페인', fmt: (r) => yn(r.campaign) }, { label: '교차 비교', fmt: (r) => yn(r.cross_compare) }, { label: '권리 기한', fmt: (r) => r.rights_until || '—' }, { label: '즉시 차단', fmt: (r) => (r.blocked ? '차단됨' : '—') }
      ], rows)),
      h('p', { class: 'note' }, d.note)
    ];
  }
};

// ---------- 차트(SVG, 값은 서버 결과 그대로) ----------
function curveSvg(d, corrected) {
  const W = 640; const H = 200; const P = 28;
  const pts = d.curve.points; const max = Math.max(1, ...pts.map((p) => Math.max(p.v, p.prev || 0)));
  const x = (i) => P + (i / Math.max(1, pts.length - 1)) * (W - 2 * P); const y = (v) => H - P - (v / max) * (H - 2 * P);
  const toIdx = (t) => { const [hh, mm] = t.split(':').map(Number); return (hh * 60 + mm) / 15; };
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': `${d.curve.date} 15분 평균 동시 재생 곡선` });
  const shift = corrected ? (d.delay_shift.find((z) => z.platform === 'web') || { delay_sec: 0 }).delay_sec : 0;
  for (const b of d.boundaries) {
    const xi = x(toIdx(b.time) + shift / 900);
    svg.append(s('line', { x1: xi, x2: xi, y1: P, y2: H - P, stroke: '#e5c158', 'stroke-opacity': '.5', 'stroke-dasharray': corrected ? '2 2' : '' }), s('text', { x: xi + 2, y: P - 6, fill: '#b9aea3', 'font-size': 10 }, b.time));
  }
  svg.append(s('polyline', { points: pts.filter((p) => p.prev != null).map((p, i) => `${x(i)},${y(p.prev)}`).join(' '), fill: 'none', stroke: '#b9aea3', 'stroke-dasharray': '4 3' }));
  svg.append(s('polyline', { points: pts.map((p, i) => `${x(i)},${y(p.v)}`).join(' '), fill: 'none', stroke: '#e5c158', 'stroke-width': 2 }));
  for (const hh of [0, 6, 12, 18, 24]) svg.append(s('text', { x: x(hh * 4) - 8, y: H - 8, fill: '#b9aea3', 'font-size': 10 }, `${hh}시`));
  svg.append(s('text', { x: 2, y: P + 4, fill: '#b9aea3', 'font-size': 10 }, Math.round(max)));
  if (corrected) svg.append(s('text', { x: W - P, y: P - 6, fill: '#e5c158', 'font-size': 10, 'text-anchor': 'end' }, `경계선 +${shift}초 (web MEASURED)`));
  return svg;
}
function r5Bars(rows) {
  const W = 420; const rowH = 22; const H = rows.length * rowH + 20; const L = 110;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': '경계별 R5 막대와 4주 평균 점' });
  rows.forEach((r, i) => {
    const y0 = 10 + i * rowH;
    svg.append(s('text', { x: 0, y: y0 + 14, fill: '#f2ede6', 'font-size': 12 }, r.time));
    if (r.status === 'OK') {
      svg.append(s('rect', { x: L, y: y0 + 3, width: (W - L - 70) * r.r5, height: 14, fill: '#e5c158' }));
      if (r.r5_4w_avg != null) svg.append(s('circle', { cx: L + (W - L - 70) * r.r5_4w_avg, cy: y0 + 10, r: 4, fill: '#14110e', stroke: '#f2ede6', 'stroke-width': 2 }));
      svg.append(s('text', { x: W - 64, y: y0 + 14, fill: '#f2ede6', 'font-size': 12 }, r.r5.toFixed(2)));
    } else {
      svg.append(s('rect', { x: L, y: y0 + 3, width: W - L - 70, height: 14, fill: '#6f665e', 'fill-opacity': '.35' }));
      svg.append(s('text', { x: L + 6, y: y0 + 14, fill: '#b9aea3', 'font-size': 11 }, r.status === 'SPARSE' ? '표본 부족' : r.status === 'NOT_COMPUTED' ? '산출 안 함' : '데이터 없음'));
    }
  });
  return svg;
}
function heatmap(cells) {
  const dates = [...new Set(cells.map((c) => c.date))].sort();
  const vals = cells.map((c) => c.ratio || 0).sort((a, b) => a - b); const med = vals[Math.floor(vals.length / 2)] || 0; const max = vals[vals.length - 1] || 1;
  const grid = h('div', { class: 'heat', role: 'table', 'aria-label': '시간대별 버퍼링 비율' });
  grid.append(h('div'), ...Array.from({ length: 24 }, (_, i) => h('div', { class: 'k' }, i % 3 === 0 ? String(i) : '')));
  for (const dt of dates) {
    grid.append(h('div', { class: 'k' }, dt.slice(5)));
    for (let hr = 0; hr < 24; hr += 1) {
      const c = cells.find((z) => z.date === dt && z.hour === hr) || { ratio: 0, attempts: 0 };
      const hot = med && c.ratio >= 2 * med;
      const a = Math.min(1, (c.ratio || 0) / max);
      grid.append(h('div', { title: `${dt} ${hr}시 버퍼링 ${pct(c.ratio, 2)} · 시도 ${c.attempts}`, style: `background:rgba(255,138,101,${(0.08 + a * 0.85).toFixed(2)});color:#1a0f0a` }, hot ? '!' : ''));
    }
  }
  return grid;
}
function dumbbell(rows, metric) {
  const W = 420; const H = rows.length * 34 + 16; const L = 120;
  const vals = rows.flatMap((r) => [r.before, r.after]); const lo = Math.min(...vals) * 0.98; const hi = Math.max(...vals) * 1.02;
  const x = (v) => L + ((v - lo) / (hi - lo || 1)) * (W - L - 90);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': `${metric} 전후 덤벨` });
  rows.forEach((r, i) => {
    const y = 18 + i * 34;
    svg.append(s('text', { x: 0, y: y + 4, fill: '#f2ede6', 'font-size': 12 }, `${r.role === 'treated' ? '대상' : '대조군'} ${r.platform}`));
    svg.append(s('line', { x1: x(r.before), x2: x(r.after), y1: y, y2: y, stroke: '#b9aea3', 'stroke-width': 3 }));
    svg.append(s('circle', { cx: x(r.before), cy: y, r: 5, fill: '#b9aea3' }), s('circle', { cx: x(r.after), cy: y, r: 6, fill: '#e5c158' }));
    svg.append(s('text', { x: W - 86, y: y + 4, fill: '#f2ede6', 'font-size': 11 }, `${pp(r.diff)}${r.excludes_zero ? '' : ' (0 포함)'}`));
  });
  return svg;
}
function layerBars(L) {
  const items = [['C0 연결', L.c0_hours], ['C1 재생', L.c1_hours], ['C2 가청 후보', L.c2_hours], ['idle_long', L.idle_long_hours]];
  const max = Math.max(...items.map((i) => i[1] || 0), 1); const W = 420; const L0 = 110;
  const svg = s('svg', { viewBox: `0 0 ${W} ${items.length * 26 + 8}`, class: 'chart', role: 'img', 'aria-label': '측정 계층 막대' });
  items.forEach(([k, v], i) => { const y = 4 + i * 26; svg.append(s('text', { x: 0, y: y + 14, fill: '#f2ede6', 'font-size': 12 }, k), s('rect', { x: L0, y, width: ((v || 0) / max) * (W - L0 - 90), height: 18, fill: i === 3 ? '#6f665e' : '#e5c158', 'fill-opacity': String(1 - i * 0.18) }), s('text', { x: W - 84, y: y + 14, fill: '#f2ede6', 'font-size': 12 }, v == null ? '—' : `${num(v)}h`)); });
  return svg;
}
function decompBars(items) {
  return table([{ label: '차이 분해', key: 'k' }, { label: '기여', fmt: (r) => `${r.v >= 0 ? '+' : ''}${(r.v * 100).toFixed(1)}%` }], items);
}

// ---------- S4 상태(테넌트별) ----------
const diagKey = () => `onair:${state.tenant}:diag`;
function loadDiag() { try { return JSON.parse(localStorage.getItem(diagKey()) || '{}'); } catch { return {}; } }
function saveDiag(v) { localStorage.setItem(diagKey(), JSON.stringify(v)); }
function pendingCount(keys) { const st = loadDiag(); return keys.filter((k) => !st[k] || st[k].status === STATUSES[0]).length; }
async function updateBadge() {
  try { const r = await api('overview'); $('#diagBadge').textContent = r.status === 200 ? String(pendingCount(r.body.data.diagnostics.keys) || '') : ''; } catch { /* 전환 중 */ }
}

// ---------- 렌더링 ----------
async function render() {
  const name = state.tab;
  panel.setAttribute('aria-busy', 'true');
  const gen = state.gen;
  try {
    const params = name === 'programs' ? { platform: state.platform, dow: state.dow } : name === 'compare' ? { change: state.change } : {};
    const { status, body } = await api(name, params);
    if (gen !== state.gen || name !== state.tab) return;
    if (status === 403 && name === 'governance') { panel.replaceChildren(h('div', { class: 'na' }, '이 역할로는 볼 수 없는 화면입니다.')); return; }
    if (status !== 200) { panel.replaceChildren(h('p', { class: 'err' }, `불러오지 못했습니다 (${status} ${body.error || ''})`)); return; }
    lastMeta = body.meta;
    $('#tenantLabel').textContent = `${body.meta.tenant} · ${body.meta.channels.join(', ')}`;
    if (!$('#from').value && body.meta.period) { $('#from').value = body.meta.period.from; $('#to').value = body.meta.period.to; }
    if (body.data.status === 'NOT_AVAILABLE') { panel.replaceChildren(h('div', { class: 'na' }, h('strong', {}, 'NOT_AVAILABLE'), ` — ${body.data.reason}`)); return; }
    panel.replaceChildren(...views[name](body.data));
  } catch (e) {
    if (e.message !== 'stale' && gen === state.gen) panel.replaceChildren(h('p', { class: 'err' }, '불러오지 못했습니다.'));
  } finally {
    if (gen === state.gen) panel.setAttribute('aria-busy', 'false');
  }
}

function select(name) {
  state.tab = name;
  document.querySelectorAll('[role=tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.report === name)));
  render();
}

// 역할·테넌트 전환: 이전 테넌트의 토큰·캐시·화면·필터를 모두 버린다(A9)
function switchTo(role, tenant) {
  const tab = state.tab === 'governance' && role !== 'admin' ? 'overview' : state.tab;
  state = fresh(role, role === 'admin' ? tenant : 'onair_a');
  state.tab = tab;
  lastMeta = null;
  panel.replaceChildren();
  $('#tenantLabel').textContent = '';
  $('#diagBadge').textContent = '';
  $('#from').value = ''; $('#to').value = '';
  $('#tenantPick').hidden = role !== 'admin';
  $('#tenant').value = state.tenant;
  document.querySelectorAll('[data-admin]').forEach((b) => { b.hidden = role !== 'admin'; });
  select(state.tab);
  updateBadge();
}

document.querySelectorAll('[role=tab]').forEach((b) => b.addEventListener('click', () => select(b.dataset.report)));
$('#role').addEventListener('change', () => switchTo($('#role').value, $('#tenant').value));
$('#tenant').addEventListener('change', () => switchTo(state.role, $('#tenant').value));
for (const id of ['#from', '#to']) $(id).addEventListener('change', () => { state.cache.clear(); render(); updateBadge(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
switchTo('customer', 'onair_a');
export { NA_TABS };
