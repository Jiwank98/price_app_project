// 제품 가격·백화점 정보·소식 업데이트 (GitHub Actions에서 실행)
//   node scripts/update-data.mjs update   웹 검색으로 확인된 사실만 data.json에 반영
//   node scripts/update-data.mjs undo     직전 업데이트 전으로 되돌리기
// 필요한 값: 환경변수 ANTHROPIC_API_KEY (저장소 Settings → Secrets → Actions)
import { readFile, writeFile, copyFile, access } from 'node:fs/promises';

const ROOT = new URL('../', import.meta.url);
const DATA = new URL('data.json', ROOT);
const PREV = new URL('data.prev.json', ROOT);
const MODEL = process.env.MODEL || 'claude-sonnet-5-5';
const MAX_SEARCHES = +process.env.MAX_SEARCHES || 10;
const mode = process.argv[2] || 'update';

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
  const { next, changes } = apply(data, result);
  await copyFile(DATA, PREV);
  next.lastUpdate = {
    at: new Date().toISOString(), mode: 'update', model: MODEL,
    changes: changes.length ? changes : ['새로 확인된 변경 사항이 없어요'],
    summary: (Array.isArray(result.summary) ? result.summary : []).slice(0, 5).map(x => String(x).slice(0, 140))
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
  const rules = RULE_KEYS.map(([k, label]) => `${k}|${label}|${k.startsWith('simple.') ? S[k.slice(7)] : R[k]}`).join('\n');
  return `너는 일본·한국 명품 가격 비교 앱의 데이터를 갱신하는 도우미야. 오늘은 ${today()}(한국 시간)이야.
web_search 도구로 아래를 확인해. 검색은 모두 합쳐 ${MAX_SEARCHES}번 이내로 해.
1) ${d.news.updatedAt || ''} 이후 나온 소식: 한국·일본 명품 가격 인상·인하(아래 목록의 브랜드 위주), 일본 외국인 면세 제도·한국 여행자 휴대품 관세 규정 변경, 삿포로 백화점(다이마루·미쓰코시·마루이이마이) 외국인 쿠폰·면세 수수료 변경
2) 위 소식에서 아래 목록 제품의 새 정가가 확인되면 그 제품의 가격
3) 아래 '면세·관세 규정' 값이 지금도 맞는지 관세청(customs.go.kr)·일본 관광청·국세청 등 공식 자료나 주요 언론으로 확인

면세·관세 규정(키|뜻|현재 값, 마지막 확인 ${R.reviewedAt || '-'}):
${rules}

현재 앱 데이터
백화점(id|이름|수수료|쿠폰):
${stores}
이미 있는 소식(중복 금지):
${news || '없음'}
제품(번호|이름|일본가 엔, 세금 포함(기준)|국내가 원(기준)):
${cat}

규칙
- 검색 결과에서 직접 확인된 숫자·사실만 써. 추정하거나 계산해서 만든 값은 절대 넣지 마.
- 모든 항목에 근거가 된 페이지 주소(url)를 넣어. 주소가 없는 항목은 버려져.
- 일본가는 세금 포함 엔화 정가, 국내가는 원화 정가. 모델·소재·사이즈가 정확히 같을 때만 바꿔.
- 바뀐 게 없으면 빈 배열로 둬.
- rulesCheck.confirmed는 위 규정 값이 지금도 맞다고 공식 자료로 확인했을 때만 true, urls에 그 근거 주소를 넣어. 확인 못 했으면 false.
- rulesCheck.changes에는 공식 자료로 값이 바뀐 게 확인된 키만, 위 목록의 키 이름 그대로 넣어.
- 모든 글은 한국어, body는 한두 문장.

JSON만 출력해:
{"news":[{"date":"YYYY-MM-DD","tag":"브랜드나 주제","title":"제목","body":"내용","src":"출처 이름","url":"https://..."}],
"catalogUpdates":[{"index":0,"jp":null,"jpAsOf":"YYYY.MM","kr":null,"krAsOf":"YYYY.MM","url":"https://..."}],
"storeUpdates":[{"id":"daimaru","fee":null,"couponRate":null,"note":"바뀐 내용","url":"https://..."}],
"rulesCheck":{"confirmed":true,"urls":["https://..."],"changes":[{"key":"allowanceUsd","value":800,"note":"바뀐 내용","url":"https://..."}]},
"summary":["바뀐 점 한 줄"]}`;
}

async function askClaude(prompt) {
  let messages = [{ role: 'user', content: prompt }], last = null, searches = 0, inTok = 0, outTok = 0;
  for (let turn = 0; turn < 6; turn++) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, max_tokens: 8000, messages, tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: MAX_SEARCHES }] })
    });
    if (!r.ok) { console.error('Claude API 오류', r.status, (await r.text()).slice(0, 500)); process.exit(1); }
    last = await r.json();
    const u = last.usage || {};
    inTok += u.input_tokens || 0; outTok += u.output_tokens || 0;
    searches += (u.server_tool_use && u.server_tool_use.web_search_requests) || 0;
    if (last.stop_reason !== 'pause_turn') break;
    messages = [...messages, { role: 'assistant', content: last.content }];
  }
  console.log(`사용량: 입력 ${inTok} 토큰, 출력 ${outTok} 토큰, 웹 검색 ${searches}회`);
  const text = (last.content || []).filter(b => b.type === 'text').map(b => b.text).join('').replace(/```(?:json)?/g, '');
  const i = text.indexOf('{'), j = text.lastIndexOf('}');
  try { return JSON.parse(text.slice(i, j + 1)); }
  catch { console.error('결과를 읽지 못했어요:\n' + text.slice(0, 800)); process.exit(1); }
}

const RULE_KEYS = [
  ['allowanceUsd', '여행자 휴대품 1인 면세 한도(미화 달러)'],
  ['reliefRate', '자진신고 감면율(%)'],
  ['reliefCap', '자진신고 감면 한도(원)'],
  ['vatRate', '한국 부가세율(%)'],
  ['jpTaxRate', '일본 소비세율(%)'],
  ['jpMinYen', '일본 외국인 면세 최소 구매액(엔, 세전)'],
  ['simple.single', '간이세율 단일세율(%)'],
  ['simple.singleMaxUsd', '단일세율 적용 한도(미화 달러)']
];
const yen = v => '¥' + Math.round(v).toLocaleString('ko-KR');
const won = v => Math.round(v).toLocaleString('ko-KR') + '원';

export function apply(data, r) {
  r = r && typeof r === 'object' ? r : {};
  const next = JSON.parse(JSON.stringify(data));
  const changes = [], td = today();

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

  // 면세·관세 규정
  const rc = r.rulesCheck && typeof r.rulesCheck === 'object' ? r.rulesCheck : null;
  if (rc && next.rules) {
    let rChanged = 0;
    (Array.isArray(rc.changes) ? rc.changes : []).forEach(u => {
      const def = RULE_KEYS.find(([k]) => k === u.key); if (!def || !isUrl(u.url)) return;
      const v = +u.value; if (!(v > 0)) return;
      const sub = u.key.startsWith('simple.'), key = sub ? u.key.slice(7) : u.key;
      const host = sub ? (next.rules.simple = next.rules.simple || {}) : next.rules;
      const old = +host[key];
      if (old > 0 && (v === old || v / old < 0.5 || v / old > 2)) return;
      changes.push(`규정 변경 · ${def[1]}: ${host[key] ?? '-'} → ${v}`);
      host[key] = v; rChanged++;
    });
    const urls = (Array.isArray(rc.urls) ? rc.urls : []).filter(isUrl);
    if ((rc.confirmed === true && urls.length) || rChanged) {
      next.rules.reviewedAt = td;
      next.rules.sources = urls.slice(0, 5).map(u => String(u).slice(0, 400));
      if (!rChanged) changes.push('면세·관세 규정: 공식 자료로 현재 값이 맞는지 확인했어요');
    }
  }

  return { next, changes };
}

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) {
  main().catch(e => { console.error(e); process.exit(1); });
}
