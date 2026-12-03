// 편성 경계 판정 순수 함수(P5 §5.1). 재생 구간 목록과 시작 시각만으로 계산한다.
// SDK 측정기(meter.mjs)는 같은 정의를 기기 안에서 실시간으로 적용하고, BYO-events 변환기(L2)는 이 함수를 쓴다.
export const PRE_MS = 60_000;
export const PRE_MIN_MS = 30_000;
export const AFTER_MS = 300_000;
export const GAP_OK_MS = 30_000;

export function evaluateBoundary(intervals, starts, { at_ms: tau, delay_status: status, uncertainty_ms: unc = 0 }) {
  if (!['MEASURED', 'ESTIMATED'].includes(status)) return null; // UNKNOWN: 산출하지 않음
  const u = status === 'ESTIMATED' ? unc : 0;
  const preTo = tau - u; const check = tau + u + AFTER_MS;
  const ov = (a, b) => intervals.reduce((s, [f, t]) => s + Math.max(0, Math.min(t, b) - Math.max(f, a)), 0);
  if (ov(preTo - PRE_MS, preTo) >= PRE_MIN_MS) {
    let cursor = preTo; let gap = 0;
    for (const [f, t] of [...intervals].sort((x, y) => x[0] - y[0])) { if (t < preTo || f > check) continue; gap = Math.max(gap, f - cursor); cursor = Math.max(cursor, t); }
    gap = Math.max(gap, check - cursor);
    const atCheck = intervals.some(([f, t]) => f < check && t >= check);
    return { pre: 1, retained5: atCheck && gap <= GAP_OK_MS ? 1 : 0, joined5: 0 };
  }
  return { pre: 0, retained5: 0, joined5: starts.some((s) => s >= preTo && s < check) ? 1 : 0 };
}
