// 수집 경로 D1 비용 추정(가정 기반, 실측 아님). 실측은 D1 응답 meta.rows_written·rows_read로 교체해야 한다.
//   node scripts/estimate-audience-costs.mjs [--participation 0.25] [--minutes 60]
// 공식 단가(Workers Paid, 확인 2026-12-03, https://developers.cloudflare.com/d1/platform/pricing/):
//   rows written 월 5천만 포함 후 $1.00/백만, rows read 월 250억 포함 후 $0.001/백만, 저장 5GB 포함 후 $0.75/GB-month
// Workers Logs(https://developers.cloudflare.com/observability/pricing/, 2026-12-01 시행): 수집 50GB/월 포함 후 $0.25/GB
// 가정(ASSUMPTION): 행당 쓰기 = 영수증 2(PK+index) + 집계행 1, 배치당 평균 집계행 2, 2분마다 1배치, 30일/월, 원/달러 1,400.
const PRICE = { writeIncluded: 50e6, writePerM: 1.0, readIncluded: 25e9, readPerM: 0.001, krw: 1400 };
const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (x.startsWith('--') ? [...a, [x.slice(2), Number(arr[i + 1])]] : a), []));
const participation = args.participation ?? 0.25;
const minutes = args.minutes ?? 60;
const rowsPerBatch = args.rowsPerBatch ?? 2;
const writesPerBatch = 2 + rowsPerBatch;
const readsPerMergeRow = 1;

const lines = ['| DAU | 참여율 | 평균 재생(분) | 배치/월 | rows written/월 | 쓰기 초과 비용($) | 원화(추정) |', '|---|---|---|---|---|---|---|'];
for (const dau of [1e3, 1e4, 5e4, 1e5, 3e5, 1e6, 2e6]) {
  const batchesMonth = dau * participation * Math.ceil(minutes / 2) * 30;
  const writes = batchesMonth * writesPerBatch + batchesMonth * rowsPerBatch * 0.1 /* merge upsert(분 행 재사용 가정) */;
  const reads = batchesMonth * rowsPerBatch * readsPerMergeRow * 96 / 30 /* late window 재합산 가정 */;
  const cost = Math.max(0, writes - PRICE.writeIncluded) / 1e6 * PRICE.writePerM + Math.max(0, reads - PRICE.readIncluded) / 1e6 * PRICE.readPerM;
  lines.push(`| ${dau.toLocaleString()} | ${participation} | ${minutes} | ${Math.round(batchesMonth).toLocaleString()} | ${Math.round(writes).toLocaleString()} | ${cost.toFixed(2)} | ${Math.round(cost * PRICE.krw).toLocaleString()} |`);
}
console.log('**추정치(가정 기반, 실측 아님).** Workers 요청·CPU, Logs, 저장 용량, Access, 기존 계정 공유분은 포함하지 않음.\n');
console.log(lines.join('\n'));
