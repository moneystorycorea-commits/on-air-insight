// HTMLMediaElement 어댑터: <audio>(hls.js 포함)의 실제 재생 이벤트를 meter에 넘긴다.
// 이 모듈은 기존 앱(js/app.js)에 아직 연결하지 않는다. 연결은 법무·사업주 승인 후 별도 작업이다.
export function attachHtmlAudio(el, meter, { channelOf }) {
  const on = (ev, fn) => el.addEventListener(ev, fn);
  const handlers = [];
  const add = (ev, fn) => { on(ev, fn); handlers.push([ev, fn]); };
  add('timeupdate', () => { if (!el.paused) meter.progress(el.currentTime); });
  add('playing', () => meter.progress(el.currentTime));
  add('waiting', () => meter.buffering());
  add('stalled', () => meter.buffering());
  add('pause', () => meter.pause());
  add('ended', () => meter.stop());
  add('error', () => meter.stop());
  add('volumechange', () => meter.muted(el.muted || el.volume === 0));
  return {
    // 앱이 채널 재생을 시도할 때 호출
    attempt() { meter.attempt(channelOf()); meter.muted(el.muted || el.volume === 0); },
    detach() { for (const [ev, fn] of handlers) el.removeEventListener(ev, fn); }
  };
}
