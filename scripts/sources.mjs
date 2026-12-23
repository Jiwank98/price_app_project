// AI 없이 코드로 확인하는 곳: 공식 페이지 대조, 뉴스 목록(RSS) 수집
import { createHash } from 'node:crypto';

export const sha = s => createHash('sha256').update(String(s)).digest('hex').slice(0, 16);
const UA = 'Mozilla/5.0 (compatible; price-app-updater/1.0; personal use)';

async function get(url, ms = 20000) {
  const r = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'ko,ja;q=0.9,en;q=0.8' }, signal: AbortSignal.timeout(ms), redirect: 'follow' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  const head = buf.subarray(0, 3000).toString('latin1');
  const cs = (/charset=["']?([\w-]+)/i.exec(r.headers.get('content-type') || '') || /charset=["']?([\w-]+)/i.exec(head) || /encoding=["']([\w-]+)/i.exec(head) || [])[1] || 'utf-8';
  try { return new TextDecoder(cs).decode(buf); } catch { return buf.toString('utf8'); }
}
const ent = s => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
export const htmlText = h => ent(h.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).normalize('NFKC').replace(/\s+/g, ' ').trim();
// 띄어쓰기·쉼표·전각 숫자 차이를 없앤 비교용 글자
const squash = t => t.replace(/[\s,]/g, '');

const cache = new Map();
export async function page(url) {
  if (!cache.has(url)) cache.set(url, get(url).then(htmlText).then(t => { if (t.length < 200) throw new Error('내용 없음'); return { ok: true, text: t }; }).catch(e => ({ ok: false, err: String(e.cause && e.cause.code || e.message).slice(0, 80) })));
  return cache.get(url);
}

/* ---- 면세·관세 규정 ---- */
const EASY_RATE = 'https://www.easylaw.go.kr/CSA/template/hwp/csm/715/3-1-2-35/parsed/content.view.html';
const EASY_DECL = 'https://www.easylaw.go.kr/CSA/template/hwp/csm/715/3-2-1-23/parsed/content.view.html';
const CUSTOMS = 'https://www.customs.go.kr/kcs/cm/cntnts/cntntsView.do?mi=2837&cntntsId=829';
const INCHEON = 'https://www.customs.go.kr/incheon_airport/cm/cntnts/cntntsView.do?mi=12546&cntntsId=6689';
const NTA = 'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shohi/';
const n = '(\\d+(?:\\.\\d+)?)';
// [주소, 숫자를 뽑는 식, 배수]
export const RULE_SOURCES = {
  allowanceUsd: [[EASY_RATE, `1인당미화${n}달러를면제`], [EASY_DECL, `합계액이미화${n}달러를초과`], [CUSTOMS, `합계기준으로미화${n}달러이하`]],
  reliefRate: [[EASY_DECL, `산출된세액을말함\\)의${n}%`], [CUSTOMS, `관세의${n}%(?:를)?경감`], [INCHEON, `${n}%(?:를|에상당하는금액을)?(?:경감|감면)`]],
  reliefCap: [[EASY_DECL, `경우에는${n}만원을넘지않는범위`, 10000], [CUSTOMS, `${n}만원(?:을넘지|한도|까지|이내)`, 10000], [INCHEON, `${n}만원(?:을넘지|한도|까지|이내)`, 10000]],
  vatRate: [[EASY_RATE, `개별소비세를합한금액의${n}%`]],
  jpTaxRate: [[NTA + '6102.htm', `標準税率[^。]{0,40}?${n}(?:%|パーセント)`, 1, 'any'], [NTA + '6101.htm', `標準税率[^。]{0,40}?${n}(?:%|パーセント)`, 1, 'any']],
  jpMinYen: [['https://www.mlit.go.jp/kankocho/tax-free/page01_000001_00021.html', `\\(税抜\\)が${n}円以上`]],
  'simple.other': [[EASY_RATE, `그외물품에대해서는${n}%의간이세율`]],
  'simple.cloth': [[EASY_RATE, `신발류:?${n}%`]]
};
const RULE_NEAR = { allowanceUsd: /800/, reliefRate: /30\s*%/, reliefCap: /20\s*만/, vatRate: /합한 금액/, jpTaxRate: /標準税率/, jpMinYen: /5,?000\s*円/, 'simple.other': /15\s*%/, 'simple.cloth': /18\s*%/ };
// 결과: {key, value, url} 확인됨 / {key, found, url} 값이 다름 / {key} 못 읽음
export const CHECK_LOG = [];
export async function checkRule(key, current) {
  for (const [url, re, mul = 1, how] of RULE_SOURCES[key] || []) {
    const p = await page(url), host = new URL(url).host;
    if (!p.ok) { CHECK_LOG.push(`${key}|${host}|${p.err}`); continue; }
    const vals = [...squash(p.text).matchAll(new RegExp(re, 'g'))].map(m => +m[1] * mul);
    if (!vals.length) {
      const at = p.text.search(RULE_NEAR[key] || /./);
      CHECK_LOG.push(`${key}|${host}|문장 못 찾음(${p.text.length}자)|${at < 0 ? '' : p.text.slice(Math.max(0, at - 60), at + 120)}`); continue;
    }
    CHECK_LOG.push(`${key}|${host}|읽음 ${vals.slice(0, 3).join(',')}`);
    if (how === 'any' ? vals.includes(+current) : vals[0] === +current) return { key, value: +current, url };
    if (how !== 'any') return { key, found: vals[0], url };
  }
  return { key };
}

/* ---- 백화점 공식 페이지 ---- */
export const STORE_SOURCES = [
  { ids: ['daimaru'], url: 'https://dmdepart.jp/flnews/e/services', fee: `ServiceFeeisupto${n}%`, coupon: `${n}%OFFShoppingSpecialCoupon` },
  { ids: ['mitsukoshi', 'maruiimai'], url: 'https://www.maruiimai.mistore.jp/common/event_calendar/inbound_top.html', coupon: `${n}%discountforoverseasvisitors` }
];
export async function checkStore(src) {
  const p = await page(src.url); if (!p.ok) return { ok: false, err: p.err };
  const q = squash(p.text), pick = re => { const m = re && new RegExp(re, 'i').exec(q); return m ? +m[1] : null; };
  // 할인·수수료가 나오는 부분만 (AI에 보낼 때 쓸 발췌와 변경 감지용)
  const excerpt = p.text.split(/(?<=[.。!?])\s+/).filter(l => /%|coupon|tax-?free|fee|免税|手数料|クーポン/i.test(l)).join('\n').slice(0, 5000);
  return { ok: true, fee: pick(src.fee), coupon: pick(src.coupon), excerpt, hash: sha(excerpt) };
}

/* ---- 뉴스 목록 (RSS) ---- */
const KB = '샤넬 OR 루이비통 OR 에르메스 OR 디올 OR 프라다 OR 불가리 OR 까르띠에 OR 티파니 OR 롤렉스 OR 반클리프';
const JB = 'シャネル OR ルイヴィトン OR エルメス OR ディオール OR プラダ OR ブルガリ OR カルティエ OR ティファニー OR ロレックス OR ヴァンクリーフ';
export const NEWS_DAYS = 14;
const FEEDS = [
  ['ko', '명품 (가격 인상 OR 가격 인하)'], ['ko', `(${KB}) (가격 인상 OR 가격 인하)`], ['ko', '여행자 휴대품 (면세한도 OR 간이세율 OR 관세)'],
  ['ja', `(${JB}) (値上げ OR 値下げ OR 価格改定)`], ['ja', '(大丸札幌 OR 札幌三越 OR 丸井今井) 免税'], ['ja', '外国人旅行者 免税 リファンド 手数料']
];
const feedUrls = ([lang, q]) => {
  const e = encodeURIComponent;
  return [
    `https://news.google.com/rss/search?q=${e(q + ' when:' + NEWS_DAYS + 'd')}&${lang === 'ko' ? 'hl=ko&gl=KR&ceid=KR:ko' : 'hl=ja&gl=JP&ceid=JP:ja'}`,
    `https://www.bing.com/news/search?q=${e(q)}&format=rss&${lang === 'ko' ? 'setlang=ko&cc=KR' : 'setlang=ja&cc=JP'}`
  ];
};
export function parseRss(xml) {
  const tag = (b, t) => { const m = new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`, 'i').exec(b); return m ? ent(m[1].replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, '')).trim() : ''; };
  return [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)].map(([b]) => {
    const src = tag(b, 'source') || tag(b, 'News:Source'); let title = tag(b, 'title');
    if (src && title.endsWith(' - ' + src)) title = title.slice(0, -src.length - 3);
    return { title: title.trim(), url: tag(b, 'link'), src, at: Date.parse(tag(b, 'pubDate')) };
  });
}
const PRICE = /인상|인하|올린|올랐|오른|오르|내린|내렸|값|가격|値上げ|値下げ|価格改定/;
const BRAND = /명품|샤넬|루이비통|에르메스|디올|프라다|불가리|까르띠에|티파니|롤렉스|반클리프|펜디|몽클레르|구찌|ブランド|シャネル|ヴィトン|エルメス|ディオール|プラダ|ブルガリ|カルティエ|ティファニー|ロレックス|ヴァンクリーフ/;
const TAX = /면세\s*한도|휴대품|간이세율|자진신고|免税|リファンド/;
const grams = t => { const s = t.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase(), g = new Set(); for (let i = 0; i < s.length - 1; i++) g.add(s.slice(i, i + 2)); return g; };
const alike = (a, b) => { let c = 0; for (const x of a) if (b.has(x)) c++; return c / Math.max(1, Math.min(a.size, b.size)); };
// 새 기사 후보만 돌려줌: 날짜, 주제, 이미 본 기사, 비슷한 제목을 코드로 거름
export async function newsCandidates(existingTitles, seen, now = Date.now()) {
  const all = []; let okFeeds = 0;
  for (const f of FEEDS) {
    for (const u of feedUrls(f)) {
      try { const xml = await get(u); if (!/<rss|<feed/i.test(xml)) throw new Error('RSS 아님'); all.push(...parseRss(xml)); okFeeds++; break; }
      catch (e) { console.log('뉴스 목록 실패:', new URL(u).host, e.message); }
    }
  }
  const seenSet = new Set(seen), kept = [], g0 = existingTitles.map(grams);
  all.filter(x => x.title && /^https?:\/\//.test(x.url) && x.at > now - NEWS_DAYS * 864e5 && x.at < now + 864e5)
    .sort((a, b) => b.at - a.at)
    .forEach(x => {
      if (!((BRAND.test(x.title) && PRICE.test(x.title)) || TAX.test(x.title))) return;
      const id = sha(x.title), g = grams(x.title);
      if (seenSet.has(id) || g0.some(o => alike(g, o) > 0.6) || kept.some(k => alike(g, k.g) > 0.6)) return;
      kept.push({ ...x, id, g });
    });
  return { total: all.length, okFeeds, feeds: FEEDS.length, items: kept.slice(0, 25).map(({ g, ...x }) => ({ ...x, date: new Date(x.at + 9 * 3600e3).toISOString().slice(0, 10) })) };
}
