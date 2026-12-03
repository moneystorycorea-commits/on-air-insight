// L2 BYO-events 변환기(P8 §5). A11: 장기 사용자 ID 필드가 결과에 없다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { convertEvents } from '../src/convert.mjs';

const mapping = JSON.parse(fs.readFileSync(new URL('../fixtures/ga4-demo-mapping.json', import.meta.url), 'utf8'));
const T0 = Date.parse('2026-12-01T07:50:00+09:00');
const ev = (ms, name, sid, extra = {}) => ({
  event_timestamp: String(ms * 1000), event_name: name, user_pseudo_id: `UPID-${sid % 3}-SECRET`, user_id: `member-${sid}`,
  device: { advertising_id: `ADID-${sid}` }, geo: { city: 'DemoCity' },
  event_params: [{ key: 'channel_id', value: { string_value: 'demo_fm' } }, { key: 'ga_session_id', value: { int_value: 9000 + sid } }, { key: 'page_location', value: { string_value: 'https://example.invalid/?uid=42' } }],
  ...extra
});

function synth({ heartbeat }) {
  const out = [];
  for (let s = 0; s < 40; s += 1) {
    const start = T0 + s * 7_000;
    const end = start + (s % 4 === 0 ? 4 * 60_000 : 25 * 60_000);
    out.push(ev(start - 800, 'audio_start_request', s), ev(start, 'audio_playing', s));
    if (heartbeat) for (let t = start + 60_000; t < end; t += 60_000) out.push(ev(t, 'audio_progress', s));
    if (s % 5 !== 0) out.push(ev(end, 'audio_stop', s)); // 5개 중 1개는 stop 누락(앱 강제 종료)
  }
  out.push(ev(T0, 'page_view', 1), ev(T0, 'scroll', 2));
  return out;
}
const boundary = { boundary_id: 'demo_fm:2026-12-01T08:00', channel: 'demo_fm', at_ms: Date.parse('2026-12-01T08:00:00+09:00'), delay_status: 'MEASURED', uncertainty_ms: 0 };

test('A11: 결과에 장기 사용자 ID·세션 키·기기 ID·원본 파라미터가 없다', () => {
  const r = convertEvents(synth({ heartbeat: false }), mapping, { boundaries: [boundary] });
  const text = JSON.stringify(r);
  for (const bad of ['user_pseudo_id', 'UPID-', 'user_id', 'member-', 'ADID-', 'advertising_id', 'ga_session_id', '9001', 'DemoCity', 'page_location', 'uid=42']) assert.ok(!text.includes(bad), bad);
  const keys = new Set(r.rows.flatMap((x) => Object.keys(x)));
  assert.deepEqual([...keys].sort(), ['attempts', 'buffering_ms', 'channel', 'minute', 'muted_ms', 'played_ms', 'qualified5', 'starts', 'stops'].sort());
  assert.deepEqual(Object.keys(r.boundaries[0]).sort(), ['boundary_id', 'channel', 'joined5', 'method', 'pre', 'retained5', 'truncated'].sort());
});

test('매핑되지 않은 이벤트는 세고, heartbeat 없음·stop 누락은 품질 경고로 남는다', () => {
  const r = convertEvents(synth({ heartbeat: false }), mapping, { boundaries: [boundary] });
  assert.deepEqual(r.quality.unmapped, { page_view: 1, scroll: 1 });
  assert.equal(r.quality.heartbeat_present, false);
  assert.equal(r.quality.sessions, 40);
  assert.equal(r.quality.sessions_without_stop, 8);
  assert.ok(r.quality.caveats.some((c) => /heartbeat 없음/.test(c)));
  assert.equal(r.boundaries[0].method, 'event_approx');
  const sum = (k) => r.rows.reduce((a, x) => a + x[k], 0);
  assert.equal(sum('attempts'), 40); assert.equal(sum('starts'), 40);
});

test('heartbeat가 있으면 stop 누락 세션을 마지막 heartbeat에서 닫아 과대 유지가 줄어든다', () => {
  const no = convertEvents(synth({ heartbeat: false }), mapping, { boundaries: [boundary] });
  const hb = convertEvents(synth({ heartbeat: true }), mapping, { boundaries: [boundary] });
  const played = (r) => r.rows.reduce((a, x) => a + x.played_ms, 0);
  assert.ok(played(hb) < played(no));
  assert.ok(hb.quality.heartbeat_present);
  assert.ok(hb.boundaries[0].retained5 <= no.boundaries[0].retained5);
});

test('지연 UNKNOWN 경계는 산출하지 않고, channel 매핑이 없으면 변환을 거부한다', () => {
  const r = convertEvents(synth({ heartbeat: false }), mapping, { boundaries: [{ ...boundary, delay_status: 'UNKNOWN' }] });
  assert.equal(r.boundaries[0].method, 'not_computed_delay_unknown');
  assert.throws(() => convertEvents([], { fields: { ts: 'a', event: 'b' }, events: {} }), /channel/);
  const missing = convertEvents([{ event_timestamp: '1', event_name: 'audio_playing', event_params: [] }], mapping);
  assert.equal(missing.quality.missing_channel, 1);
});
