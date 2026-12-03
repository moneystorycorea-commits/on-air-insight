// 권리 레지스터(legal_review/rights_register_template.csv 형식) → 서버 기능 플래그.
// 값 규칙(09 §4): UNKNOWN(기본) / DENIED / ALLOWED:<범위> / N/A. 빈칸·UNKNOWN·DENIED·N/A는 모두 불허(fail closed).
// 공통 전제(하나라도 없으면 모든 기능 불허): contract_type A/B, authority_evidence_doc_id, 유효한 contract_start ≤ 지금 < contract_end,
// reviewer, last_reviewed. third_party_sale은 제품 정책상 레지스터 값과 무관하게 항상 꺼진다(데이터 판매 사업 아님).

export const CAPABILITIES = {
  collection: 'playback_stats_internal',
  dashboard: 'customer_dashboard',
  campaign: 'ad_asrun_log',
  cross_compare: 'cross_broadcaster_compare',
  post_term_aggregate: 'post_term_aggregate_use',
  schedule: 'schedule_program_data'
};
export const NEVER = ['third_party_sale'];

export function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i += 1; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const [header, ...body] = rows.filter((r) => r.some((c) => c.trim() !== ''));
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] || '').trim()])));
}

const allowed = (v) => /^ALLOWED(:|$)/.test(String(v || '').trim());
const validDate = (s) => /^\d{4}-\d{2}-\d{2}/.test(s || '') && Number.isFinite(Date.parse(s));

export function evaluateChannel(row, now = Date.now()) {
  const reasons = [];
  const ct = row['contract_type(A/B/none)'] || row.contract_type || '';
  if (!['A', 'B'].includes(ct)) reasons.push('contract_type');
  if (!row.authority_evidence_doc_id) reasons.push('authority_evidence');
  if (!validDate(row.contract_start) || Date.parse(row.contract_start) > now) reasons.push('contract_start');
  if (!validDate(row.contract_end) || Date.parse(row.contract_end) <= now) reasons.push('contract_end');
  if (!row.reviewer || !row.last_reviewed) reasons.push('review');
  const base = reasons.length === 0;
  const caps = {};
  for (const [cap, col] of Object.entries(CAPABILITIES)) {
    caps[cap] = base && allowed(row[col]);
    if (base && !caps[cap]) reasons.push(`${cap}:${row[col] || 'BLANK'}`);
  }
  for (const col of NEVER) if (allowed(row[col])) reasons.push(`${col}:policy_off`);
  return { channel: row.channel_id, caps, rights_until: base ? row.contract_end : null, reasons };
}

// code_flag_state 예: "collection=on;dashboard=off". 비어 있으면 "모두 off"로 본다.
export function parseFlagState(s) {
  const out = Object.fromEntries(Object.keys(CAPABILITIES).map((k) => [k, false]));
  for (const part of String(s || '').split(';')) {
    const [k, v] = part.split('=').map((x) => (x || '').trim());
    if (k in out) out[k] = v === 'on';
  }
  return out;
}
export const formatFlagState = (caps) => Object.keys(CAPABILITIES).map((k) => `${k}=${caps[k] ? 'on' : 'off'}`).join(';');

// 09 §5.2 요구: ① ALLOWED만 켬(fail closed) ② 레지스터 변경과 플래그 변경을 같은 기록에(change_record) ③ 채널 즉시 차단
// (AUDIENCE_BLOCKED_CHANNELS, 수집기 config.mjs) ④ register_scope가 다른 행은 서로의 플래그를 켜지 못함 ⑤ doc_id만 기록.
export function buildSourceConfig(rows, { sourceId, scope, platforms, origins = [], hmacSecretEnv, now = Date.now() }) {
  if (!scope) throw new Error('scope required (register_scope)');
  const channels = {}; const drift = []; const ignored = [];
  const seen = new Set();
  for (const row of rows) {
    if (!row.channel_id) continue;
    if ((row.register_scope || '') !== scope) { ignored.push({ channel: row.channel_id, register_scope: row.register_scope || 'BLANK' }); continue; }
    if (seen.has(row.channel_id)) throw new Error(`duplicate channel in scope ${scope}: ${row.channel_id}`);
    seen.add(row.channel_id);
    const ev = evaluateChannel(row, now);
    channels[ev.channel] = { platforms: row.platforms ? row.platforms.split(';').map((x) => x.trim()).filter(Boolean) : [], collection: ev.caps.collection, dashboard: ev.caps.dashboard, campaign: ev.caps.campaign, cross_compare: ev.caps.cross_compare, rights_until: ev.rights_until };
    const recorded = parseFlagState(row.code_flag_state);
    const matches = Object.keys(CAPABILITIES).every((k) => recorded[k] === ev.caps[k]);
    const claimed = (row['code_flag_matches_register(Y/N)'] || '').toUpperCase();
    drift.push({ channel: ev.channel, computed: formatFlagState(ev.caps), recorded: formatFlagState(recorded), matches, register_says: claimed || 'BLANK', register_claim_correct: claimed === (matches ? 'Y' : 'N'), reasons: ev.reasons });
  }
  const source = { platforms, origins, channels, register_scope: scope };
  if (hmacSecretEnv) source.hmac_secret_env = hmacSecretEnv;
  return { sources: { [sourceId]: source }, drift, ignored };
}
