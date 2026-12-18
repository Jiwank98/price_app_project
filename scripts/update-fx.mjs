// 매일 환율을 받아 data.json의 market만 바꿉니다. (GitHub Actions에서 실행)
// 무료·키 없는 공개 환율 API 두 곳을 차례로 시도합니다.
import { readFile, writeFile } from 'node:fs/promises';

const FILE = new URL('../data.json', import.meta.url);

async function fromErApi() {
  const r = await fetch('https://open.er-api.com/v6/latest/USD');
  if (!r.ok) throw new Error('er-api ' + r.status);
  const j = await r.json();
  if (j.result !== 'success') throw new Error('er-api result ' + j.result);
  return { krw: j.rates.KRW, jpy: j.rates.JPY, source: 'ExchangeRate-API 시장 환율' };
}
async function fromFrankfurter() {
  const r = await fetch('https://api.frankfurter.app/latest?from=USD&to=KRW,JPY');
  if (!r.ok) throw new Error('frankfurter ' + r.status);
  const j = await r.json();
  return { krw: j.rates.KRW, jpy: j.rates.JPY, source: '유럽중앙은행 기준 환율(Frankfurter)' };
}

let q = null, errs = [];
for (const f of [fromErApi, fromFrankfurter]) {
  try { q = await f(); break; } catch (e) { errs.push(String(e)); }
}
if (!q) { console.error('환율을 받지 못했어요:', errs.join(' / ')); process.exit(1); }

const usd = Math.round(q.krw * 100) / 100;
const jpy100 = Math.round((q.krw / q.jpy) * 100 * 100) / 100;
// 비정상 값은 버립니다.
if (!(usd > 900 && usd < 2500 && jpy100 > 500 && jpy100 < 1500)) {
  console.error('비정상 환율이라 저장하지 않아요:', usd, jpy100); process.exit(1);
}

const data = JSON.parse(await readFile(FILE, 'utf8'));

function mergeHist(a, b, overwrite) {
  const m = new Map(a.map(h => [h.d, h]));
  b.forEach(h => { if (h && h.d && +h.v > 0 && (overwrite || !m.has(h.d))) m.set(h.d, { d: h.d, v: Math.round(+h.v * 100) / 100 }); });
  return [...m.values()].sort((x, y) => (x.d < y.d ? -1 : 1));
}
// 처음 한 번: 유럽중앙은행 기준 환율로 지난 120일을 채움 (영업일만)
async function seedHistory() {
  const end = new Date().toISOString().slice(0, 10), start = new Date(Date.now() - 120 * 864e5).toISOString().slice(0, 10);
  for (const base of ['https://api.frankfurter.app', 'https://api.frankfurter.dev/v1']) {
    try {
      const r = await fetch(`${base}/${start}..${end}?from=JPY&to=KRW`);
      if (!r.ok) continue;
      const j = await r.json();
      const out = Object.entries(j.rates || {}).map(([d, v]) => ({ d, v: v.KRW * 100 })).filter(h => h.v > 500 && h.v < 1500);
      if (out.length) { console.log(`지난 환율 ${out.length}일치를 채웠어요`); return out; }
    } catch (e) { /* 다음 주소 시도 */ }
  }
  console.log('지난 환율을 받지 못했어요 (오늘부터 쌓여요)');
  return [];
}
const now = new Date();
const kst = new Date(now.getTime() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
// 날짜별 기록 (환율 추이 그래프용, 최근 180일)
let history = Array.isArray(data.market && data.market.history) ? data.market.history : [];
if (history.length < 20) history = mergeHist(history, await seedHistory());
const day = kst.slice(0, 10);
history = mergeHist(history, [{ d: day, v: jpy100 }], true).slice(-180);
data.market = { jpy100, usd, asOf: kst, source: q.source, updatedAt: now.toISOString(), history };
await writeFile(FILE, JSON.stringify(data, null, 1) + '\n');
console.log(`100엔 ${jpy100}원, 1달러 ${usd}원 (${q.source}, ${kst} KST)`);
