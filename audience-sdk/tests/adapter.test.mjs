import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeter } from '../src/meter.mjs';
import { attachHtmlAudio } from '../src/adapter-html-audio.mjs';

// <audio> 흉내: EventTarget + currentTime·paused·muted·volume
function fakeAudio() {
  const el = new EventTarget();
  Object.assign(el, { currentTime: 0, paused: true, muted: false, volume: 1 });
  el.fire = (type) => el.dispatchEvent(new Event(type));
  return el;
}

test('HTML audio 어댑터: playing/timeupdate/waiting/pause/volumechange를 측정기로 옮긴다', () => {
  const c = { wall: Date.UTC(2026, 11, 1), mono: 1000 };
  const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  const el = fakeAudio();
  const a = attachHtmlAudio(el, m, { channelOf: () => 'demo_a' });
  a.attempt();
  c.wall += 500; c.mono += 500; el.paused = false; el.fire('playing');
  const tick = (ms) => { for (let t = 0; t < ms; t += 250) { c.wall += 250; c.mono += 250; el.currentTime += 0.25; el.fire('timeupdate'); } };
  tick(10_000);
  el.fire('waiting'); c.wall += 2000; c.mono += 2000; el.fire('playing');
  el.muted = true; el.fire('volumechange'); tick(5_000);
  el.paused = true; el.fire('pause');
  a.detach();
  el.fire('timeupdate');
  m.stop();
  const rows = m.drain({ final: true });
  const sum = (f) => rows.reduce((x, r) => x + r[f], 0);
  assert.equal(sum('played_ms'), 15_000);
  assert.equal(sum('muted_ms'), 5_000);
  assert.equal(sum('buffering_ms'), 2_500);
  assert.equal(sum('starts'), 1);
});
