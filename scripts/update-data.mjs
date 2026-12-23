// 제품 가격·백화점 정보·소식 업데이트 (GitHub Actions에서 실행)
//   node scripts/update-data.mjs update   웹 검색으로 확인된 사실만 data.json에 반영
//   node scripts/update-data.mjs undo     직전 업데이트 전으로 되돌리기
// 필요한 값: 환경변수 ANTHROPIC_API_KEY (저장소 Settings → Secrets → Actions)
import { readFile, writeFile, copyFile, access } from 'node:fs/promises';

const ROOT = new URL('../', import.meta.url);
const DATA = new URL('data.json', ROOT);
const PREV = new URL('data.prev.json', ROOT);
const MODEL = process.env.MODEL || 'claude-sonnet-5-5';
const MAX_SEARCHES = +process.env.MAX_SEARCHES || 20;
const mode = process.argv[2] || 'update';
const USAGE = []; // 호출별 토큰 사용량 (data.json의 lastUpdate.usage에 남김)
const RUN = new Date().toISOString(); // 이번 업데이트 실행 표시

const kstNow = () => new Date(Date.now() + 9 * 3600e3);
const today = () => kstNow().toISOString().slice(0, 10);
const isUrl = u => /^https?:\/\/[^\s]+$/.test(String(u || ''));

async function main() {
  if (mode === 'undo') {
    try { await access(PREV); } catch { console.error('되돌릴 이전 데이터가 없어요.'); process.exit(1); }
    const prev = JSON.parse(await readFile(PREV, 'utf8'));
    const cur = JSON.parse(await readFile(DATA, 'utf8'));
    prev.market = cur.market; // 환율은 최신 값 유지
    prev.lastUpdate = { at: new Date().toISOString(), mode: 'undo', changes: ['직전 업데이트 전으로 되돌렸어요 (환율은 최신 값 유지)'], summary: [] };
    await writeFile(DATA, JSON.stringify(prev, null, 1) + '\n');
    console.log('되돌렸어요');
    return;
  }

  if (!process.env.ANTHROPIC_API_KEY) { console.error('ANTHROPIC_API_KEY가 없어요.'); process.exit(1); }
  const data = JSON.parse(await readFile(DATA, 'utf8'));
  const result = await askClaude(buildPrompt(data));
  let { next, changes } = apply(data, result);
  const notes = (Array.isArray(result.summary) ? result.summary : []).slice(0, 5).map(x => String(x).slice(0, 140));

  // 면세·관세 규정: 이번 업데이트에서 8개를 모두 확인할 때까지 남은 것만 따로 다시 확인 (최대 2번 더)
  for (let round = 1; round <= RULE_ROUNDS; round++) {
    const missing = missingRules(next);
    if (!missing.length) break;
    console.log(`규정 추가 확인 ${round}차: ${missing.map(([k]) => k).join(', ')}`);
    let rr;
    try { rr = await askClaude(buildRulesPrompt(next, missing), RULE_SEARCHES); }
    catch (e) { console.error('규정 추가 확인 실패:', e.message); break; }
    const o = apply(next, { rulesCheck: rr.rulesCheck, news: [] }, { rulesOnly: true });
    next = o.next; changes = changes.concat(o.changes);
  }
  const left = missingRules(next);
  if (left.length) changes.push(`면세·관세 규정 ${RULE_KEYS.length}개 중 ${left.length}개를 이번에 확인하지 못해 규정 확인일은 그대로 뒀어요: ${left.map(([, l]) => l).join(', ')}`);
  else changes.push(`면세·관세 규정 ${RULE_KEYS.length}개를 모두 확인해 규정 확인일을 오늘로 바꿨어요`);
  next.rules.missing = left.map(([k]) => k);

  await copyFile(DATA, PREV);
  next.lastUpdate = {
    at: new Date().toISOString(), mode: 'update', model: MODEL,
    changes: changes.length ? changes : ['새로 확인된 변경 사항이 없어요'],
    summary: notes,
    usage: USAGE
  };
  await writeFile(DATA, JSON.stringify(next, null, 1) + '\n');
  console.log('바뀐 점:\n- ' + next.lastUpdate.changes.join('\n- '));
}

function buildPrompt(d) {
  const items = d.catalog.items;
  const cat = items.map((c, i) => `${i}|${c.b} ${c.n}|jp:${c.jp ?? '-'}(${c.jpAsOf || ''})|kr:${c.kr ?? '-'}(${c.krAsOf || ''})${c.jpOnly ? '|일본한정' : ''}`).join('\n');
  const stores = d.stores.stores.map(s => `${s.id}|${s.name}|수수료 ${s.fee}%|쿠폰 ${s.coupon && s.coupon.rate || 0}%`).join('\n');
  const news = (d.news.items || []).slice(0, 15).map(n => `${n.date} ${n.title}`).join('\n');
  const R = d.rules || {}, S = R.simple || {};
  const ck = R.checked || {};
  const rules = RULE_KEYS.map(([k, label]) => `${k}|${label}|${ruleVal(R, k)}|마지막 확인 ${ck[k] ? ck[k].at : '없음'}`).join('\n');
  const since = new Date(Date.now() - 30 * 864e5 + 9 * 3600e3).toISOString().slice(0, 10);
  return `너는 일본·한국 명품 가격 비교 앱의 데이터를 갱신하는 도우미야. 오늘은 ${today()}(한국 시간)이야.
web_search 도구로 아래 세 가지를 모두 확인해. 검색은 모두 합쳐 ${MAX_SEARCHES}번 이내로, 세 가지에 골고루 나눠 써.

A) 소식 (검색 6~8번): ${since} 이후(최근 30일) 나온 기사 중 '이미 있는 소식'에 없는 것.
   - 한국·일본 명품 가격 인상·인하: 아래 제품 목록의 브랜드(샤넬, 루이비통, 에르메스, 디올, 프라다, 불가리, 까르띠에, 반클리프 아펠, 티파니, 롤렉스 등)
   - 한국어 검색 예: "명품 가격 인상 ${Number(today().slice(5, 7))}월", "불가리 가격 인상", "샤넬 가격 인상"
   - 일본어 검색 예: "シャネル 値上げ ${today().slice(0, 4)}年", "ブランド 価格改定 ${Number(today().slice(5, 7))}月"
   - 기사 발행일과 '연도'를 꼭 확인해. 작년 같은 달 기사를 올해 것으로 착각하지 마. 발행일이 확인되지 않으면 넣지 마.
B) 백화점 (검색 3~4번): 삿포로 다이마루(大丸札幌)·미쓰코시(札幌三越)·마루이이마이(丸井今井)의 외국인 쿠폰, 면세(리펀드) 수수료 변경.
   - 일본어 검색 예: "大丸札幌 免税 手数料", "札幌三越 海外 クーポン", "丸井今井 免税 還付"
C) 면세·관세 규정 (검색 4~6번): 아래 규정 값이 지금도 맞는지 키마다 근거를 찾아. '마지막 확인'이 오래된 키부터.
   - 한국: 관세청(customs.go.kr) '여행자 휴대품 면세 한도', '자진신고 감면', '간이세율'
   - 일본: 관광청·국세청(nta.go.jp) '輸出物品販売場制度 リファンド方式', '免税 5,000円'

현재 앱 데이터
백화점(id|이름|수수료|쿠폰):
${stores}
이미 있는 소식(중복 금지):
${news || '없음'}
면세·관세 규정(키|뜻|현재 값|마지막 확인):
${rules}
제품(번호|이름|일본가 엔, 세금 포함(기준)|국내가 원(기준)):
${cat}

규칙
- 검색 결과에서 직접 확인된 숫자·사실만 써. 추정하거나 계산해서 만든 값은 절대 넣지 마.
- 모든 항목에 근거가 된 페이지 주소(url)를 넣어. 주소가 없는 항목은 버려져.
- 소식에서 위 제품의 새 정가(모델·소재·사이즈가 정확히 같은 것)가 나오면 catalogUpdates에도 넣어. 일본가는 세금 포함 엔화, 국내가는 원화.
- rulesCheck.verified: 공식 자료나 주요 언론에서 현재 값과 같다고 확인한 키만, 키마다 근거 url과 함께.
- rulesCheck.changes: 값이 바뀌었다고 확인된 키만, 위 키 이름 그대로.
- storesChecked: 백화점 공식 페이지를 직접 확인했으면 그 주소들.
- 해당 없는 칸은 빈 배열로 둬. 모든 글은 한국어, body는 한두 문장.

JSON만 출력해:
{"news":[{"date":"YYYY-MM-DD","tag":"브랜드나 주제","title":"제목","body":"내용","src":"출처 이름","url":"https://..."}],
"catalogUpdates":[{"index":0,"jp":null,"jpAsOf":"YYYY.MM","kr":null,"krAsOf":"YYYY.MM","url":"https://..."}],
"storeUpdates":[{"id":"daimaru","fee":null,"couponRate":null,"note":"바뀐 내용","url":"https://..."}],
"storesChecked":["https://..."],
"rulesCheck":{"verified":[{"key":"allowanceUsd","value":800,"url":"https://..."}],"changes":[{"key":"jpMinYen","value":5000,"note":"바뀐 내용","url":"https://..."}]},
"summary":["바뀐 점이나 확인한 점 한 줄"]}`;
}

async function askClaude(prompt, maxSearches = MAX_SEARCHES) {
  let messages = [{ role: 'user', content: prompt }], last = null, searches = 0, inTok = 0, outTok = 0;
  for (let turn = 0; turn < 6; turn++) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, max_tokens: 8000, messages, tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: maxSearches }] })
    });
    if (!r.ok) throw new Error('Claude API 오류 ' + r.status + ' ' + (await r.text()).slice(0, 500));
    last = await r.json();
    const u = last.usage || {};
    inTok += u.input_tokens || 0; outTok += u.output_tokens || 0;
    searches += (u.server_tool_use && u.server_tool_use.web_search_requests) || 0;
    if (last.stop_reason !== 'pause_turn') break;
    messages = [...messages, { role: 'assistant', content: last.content }];
  }
  USAGE.push({ in: inTok, out: outTok, searches });
  console.log(`사용량: 입력 ${inTok} 토큰, 출력 ${outTok} 토큰, 웹 검색 ${searches}회`);
  const text = (last.content || []).filter(b => b.type === 'text').map(b => b.text).join('').replace(/```(?:json)?/g, '');
  const i = text.indexOf('{'), j = text.lastIndexOf('}');
  try { return JSON.parse(text.slice(i, j + 1)); }
  catch { throw new Error('결과를 읽지 못했어요:\n' + text.slice(0, 800)); }
}

const RULE_ROUNDS = 2, RULE_SEARCHES = 8;
// 키마다 확인할 곳 (검색 힌트)
const RULE_HINTS = {
  allowanceUsd: '관세청 여행자 휴대품 면세 한도, 관세법 시행규칙 제48조(law.go.kr)',
  reliefRate: '관세청 여행자 휴대품 자진신고 감면, 관세법 제96조',
  reliefCap: '관세청 자진신고 감면 한도(15만원 → 20만원 등)',
  vatRate: '부가가치세법 제30조 세율(law.go.kr), 국세청',
  jpTaxRate: '일본 국세청(nta.go.jp) 消費税 標準税率',
  jpMinYen: '일본 관광청·국세청 輸出物品販売場 免税 購入金額 5,000円 以上',
  'simple.other': '관세법 시행령 별표2 간이세율 제4호(제1~3호에 해당하지 않는 물품), easylaw.go.kr·law.go.kr',
  'simple.cloth': '관세법 시행령 별표2 간이세율 제3호(의류·직물제품·신발류), easylaw.go.kr·law.go.kr'
};
function missingRules(d) {
  const c = (d.rules && d.rules.checked) || {};
  return RULE_KEYS.filter(([k]) => !(c[k] && c[k].run === RUN));
}
function buildRulesPrompt(d, missing) {
  const R = d.rules || {}, S = R.simple || {};
  const list = missing.map(([k, label]) => `${k}|${label}|현재 값 ${ruleVal(R, k)}|찾아볼 곳: ${RULE_HINTS[k] || ''}`).join('\n');
  return `오늘은 ${today()}(한국 시간)이야. 일본·한국 명품 가격 비교 앱의 '면세·관세 규정' 값 중 아래 항목이 지금도 맞는지 web_search로 확인해.
검색은 ${RULE_SEARCHES}번 이내. 한국 항목은 관세청(customs.go.kr)·국가법령정보센터(law.go.kr)·국세청, 일본 항목은 국세청(nta.go.jp)·관광청 같은 공식 자료를 우선으로, 없으면 주요 언론 기사를 써.

확인할 항목(키|뜻|현재 값|찾아볼 곳):
${list}

규칙
- 검색 결과에서 직접 확인된 값만. 추정 금지. 항목마다 근거 페이지 주소(url) 필수.
- 현재 값과 같다고 확인되면 verified, 다른 값으로 바뀐 게 확인되면 changes에 넣어.
- 확인하지 못한 항목은 넣지 마.

JSON만 출력해:
{"rulesCheck":{"verified":[{"key":"vatRate","value":10,"url":"https://..."}],"changes":[{"key":"키","value":0,"note":"바뀐 내용","url":"https://..."}]}}`;
}

const RULE_KEYS = [
  ['allowanceUsd', '여행자 휴대품 1인 면세 한도(미화 달러)'],
  ['reliefRate', '자진신고 감면율(%)'],
  ['reliefCap', '자진신고 감면 한도(원)'],
  ['vatRate', '한국 부가세율(%)'],
  ['jpTaxRate', '일본 소비세율(%)'],
  ['jpMinYen', '일본 외국인 면세 최소 구매액(엔, 세전)'],
  ['simple.other', '간이세율: 가방·지갑·시계·보석 등 그 외 물품(%)'],
  ['simple.cloth', '간이세율: 의류·신발(%)']
];
// 간이세율은 여러 품목이 한 세율을 같이 써요 (1,000달러 이하 단일세율 20%는 2023년 2월 폐지)
const RATE_GROUPS = { 'simple.other': ['bag', 'slg', 'watch', 'jewel', 'acc'], 'simple.cloth': ['cloth', 'shoes'] };
function ruleVal(R, k) {
  const g = RATE_GROUPS[k];
  return g ? (((R.simple || {}).rates) || {})[g[0]] : R[k];
}
function setRule(R, k, v) {
  const g = RATE_GROUPS[k];
  if (!g) { R[k] = v; return; }
  R.simple = R.simple || {}; R.simple.rates = R.simple.rates || {};
  g.forEach(sub => { R.simple.rates[sub] = v; });
}
const yen = v => '¥' + Math.round(v).toLocaleString('ko-KR');
const won = v => Math.round(v).toLocaleString('ko-KR') + '원';

function applyRules(next, r, changes, td) {
  // 면세·관세 규정: 키마다 확인 날짜와 근거를 남김
  const rc = r.rulesCheck && typeof r.rulesCheck === 'object' ? r.rulesCheck : null;
  if (rc && next.rules) {
    const R = next.rules, checked = R.checked = R.checked || {};
    const ok = [];
    (Array.isArray(rc.verified) ? rc.verified : []).forEach(u => {
      const def = RULE_KEYS.find(([k]) => k === u.key); if (!def || !isUrl(u.url)) return;
      if (+u.value !== +ruleVal(R, u.key)) return; // 현재 값과 같을 때만 '확인'
      checked[u.key] = { at: td, run: RUN, url: String(u.url).slice(0, 400) }; ok.push(def[1]);
    });
    (Array.isArray(rc.changes) ? rc.changes : []).forEach(u => {
      const def = RULE_KEYS.find(([k]) => k === u.key); if (!def || !isUrl(u.url)) return;
      const v = +u.value; if (!(v > 0)) return;
      const old = +ruleVal(R, u.key);
      if (old > 0 && (v === old || v / old < 0.5 || v / old > 2)) return;
      changes.push(`규정 변경 · ${def[1]}: ${old || '-'} → ${v}`);
      setRule(R, u.key, v); checked[u.key] = { at: td, run: RUN, url: String(u.url).slice(0, 400) };
    });
    if (ok.length) changes.push(`면세·관세 규정 ${ok.length}개 확인: ${ok.join(', ')}`);
    // 이번 업데이트에서 8개 모두 확인됐을 때만 규정 확인일을 오늘로
    if (RULE_KEYS.every(([k]) => checked[k] && checked[k].run === RUN)) R.reviewedAt = td;
  }

  return { next, changes };
}

export function apply(data, r, opt = {}) {
  r = r && typeof r === 'object' ? r : {};
  const next = JSON.parse(JSON.stringify(data));
  const changes = [], td = today();

  if (opt.rulesOnly) return applyRules(next, r, changes, td);

  // 소식
  const old = new Set((next.news.items || []).map(n => String(n.title).trim()));
  const fresh = (Array.isArray(r.news) ? r.news : [])
    .filter(n => n && n.title && isUrl(n.url) && !old.has(String(n.title).trim()))
    .slice(0, 6)
    .map(n => ({ date: String(n.date || td).slice(0, 10), tag: String(n.tag || '소식').slice(0, 20), title: String(n.title).slice(0, 80), body: String(n.body || '').slice(0, 240), src: String(n.src || '').slice(0, 40), url: String(n.url).slice(0, 400) }));
  next.news = { updatedAt: td, items: fresh.concat(next.news.items || []).slice(0, 40) };
  if (fresh.length) changes.push(`새 소식 ${fresh.length}개: ` + fresh.map(n => n.title).join(' / '));

  // 제품 가격
  let catChanged = 0;
  (Array.isArray(r.catalogUpdates) ? r.catalogUpdates : []).forEach(u => {
    const i = +u.index, it = next.catalog.items[i];
    if (!Number.isInteger(i) || !it || !isUrl(u.url)) return;
    [['jp', 'jpAsOf'], ['kr', 'krAsOf']].forEach(([k, ak]) => {
      const v = +u[k]; if (!(v > 0)) return;
      if (it[k] > 0) { const ratio = v / it[k]; if (ratio < 0.6 || ratio > 1.6 || v === it[k]) return; }
      changes.push(`${it.b} ${it.n}: ${k === 'jp' ? '일본가 ' + (it[k] ? yen(it[k]) : '-') + ' → ' + yen(v) : '국내가 ' + (it[k] ? won(it[k]) : '-') + ' → ' + won(v)}`);
      it[k] = Math.round(v); it[ak] = String(u[ak] || td.slice(0, 7).replace('-', '.')).slice(0, 16);
      it[k + 'Src'] = String(u.url).slice(0, 400);
      catChanged++;
    });
  });
  if (catChanged) next.catalog.updatedAt = td;

  // 백화점
  let stChanged = 0;
  (Array.isArray(r.storeUpdates) ? r.storeUpdates : []).forEach(u => {
    const s = next.stores.stores.find(x => x.id === u.id); if (!s || !isUrl(u.url)) return;
    const f = +u.fee, c = +u.couponRate;
    if (u.fee != null && f >= 0 && f <= 5 && f !== s.fee) { changes.push(`${s.name} 면세 수수료 ${s.fee}% → ${f}%`); s.fee = f; stChanged++; }
    if (u.couponRate != null && s.coupon && c >= 0 && c <= 20 && c !== s.coupon.rate) { changes.push(`${s.name} 외국인 쿠폰 ${s.coupon.rate}% → ${c}%`); s.coupon.rate = c; stChanged++; }
  });
  if (stChanged) next.stores.updatedAt = td;

  applyRules(next, r, changes, td);

  // 백화점 공식 페이지를 확인했으면 확인일 갱신
  const sc = (Array.isArray(r.storesChecked) ? r.storesChecked : []).filter(isUrl);
  if (sc.length && !stChanged) { next.stores.updatedAt = td; changes.push('백화점 공식 페이지 확인: 바뀐 점 없음'); }

  return { next, changes };
}

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) {
  main().catch(e => { console.error(e); process.exit(1); });
}
