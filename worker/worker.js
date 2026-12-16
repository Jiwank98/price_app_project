// 명품 가격 비교 앱 — AI 서버 (Cloudflare Worker)
// 하는 일
//   POST /ai             사진으로 제품 찾기(kind:"photo"), 제품 검색(kind:"search", 웹 검색 포함)
//   POST /update         GitHub의 데이터 업데이트 작업 실행(mode: "update" | "undo")
//   GET  /update/status  그 작업이 어디까지 됐는지
//   GET  /health         설정 확인용(암호 없이)
// Cloudflare에 넣어야 하는 값(Settings → Variables and Secrets)
//   ANTHROPIC_API_KEY (비밀)  Claude API 키
//   APP_PASSWORD      (비밀)  앱 AI 기능 암호
//   GITHUB_TOKEN      (비밀)  저장소 Actions 실행 권한이 있는 토큰
//   GITHUB_REPO               "아이디/저장소이름"
//   ALLOWED_ORIGIN            "https://아이디.github.io" (여러 개면 쉼표로)
//   선택: MODEL, DAILY_AI_LIMIT(기본 60), DAILY_UPDATE_LIMIT(기본 6), KV 바인딩 LIMITS

const API = 'https://api.anthropic.com/v1/messages';
const DEFAULT_MODEL = 'claude-sonnet-5-5';
const WEB_SEARCH = 'web_search_20250305';
const WORKFLOW = 'update.yml';
const SUBS = 'jewel(귀금속·보석), acc(비귀금속 액세서리), bag(가방), watch(시계), slg(지갑·소품), cloth(의류), shoes(신발), fur(모피)';

export default {
  async fetch(req, env) {
    const origin = req.headers.get('origin') || '';
    // 주소는 대소문자를 가리지 않아요 (브라우저는 항상 소문자로 보냄)
    const allowed = String(env.ALLOWED_ORIGIN || '').split(',').map(s => s.trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean);
    const okOrigin = !origin || !allowed.length || allowed.includes(origin.toLowerCase());
    const cors = {
      // 막힌 사이트에도 오류 문장은 읽을 수 있게 돌려줌 (AI 기능은 실행 안 됨)
      'access-control-allow-origin': origin || '*',
      'access-control-allow-headers': 'content-type,x-app-pass',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-max-age': '86400',
      'vary': 'origin'
    };
    const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!okOrigin) return json({ code: 'forbidden', message: '이 사이트 주소(' + origin + ')가 AI 서버의 ALLOWED_ORIGIN과 달라요.' }, 403);

    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (path === '/' || path === '/health') {
      return json({ ok: true, ai: !!env.ANTHROPIC_API_KEY, password: !!env.APP_PASSWORD, update: !!(env.GITHUB_TOKEN && env.GITHUB_REPO) });
    }
    if (!env.APP_PASSWORD || !(await sameText(req.headers.get('x-app-pass') || '', env.APP_PASSWORD))) {
      return json({ code: 'need_pass', message: '암호가 맞지 않아요.' }, 401);
    }

    try {
      if (path === '/ai' && req.method === 'POST') {
        if (!env.ANTHROPIC_API_KEY) return json({ code: 'not_configured', message: 'API 키가 설정되지 않았어요.' }, 503);
        const len = +(req.headers.get('content-length') || 0);
        if (len > 4_000_000) return json({ code: 'too_large', message: '사진이 너무 커요.' }, 413);
        if (!(await underLimit(env, 'ai', +env.DAILY_AI_LIMIT || 60))) return json({ code: 'rate_limited', message: '오늘 AI 사용 횟수를 다 썼어요.' }, 429);
        const body = await req.json().catch(() => ({}));
        return json(await runAi(env, body));
      }
      if (path === '/update' && req.method === 'POST') {
        if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return json({ code: 'not_configured', message: 'GitHub 연결이 설정되지 않았어요.' }, 503);
        if (!(await underLimit(env, 'update', +env.DAILY_UPDATE_LIMIT || 6))) return json({ code: 'rate_limited', message: '오늘 업데이트 횟수를 다 썼어요.' }, 429);
        const body = await req.json().catch(() => ({}));
        const mode = body.mode === 'undo' ? 'undo' : 'update';
        const since = new Date(Date.now() - 10_000).toISOString().replace(/\.\d+Z$/, 'Z');
        const r = await gh(env, `/actions/workflows/${WORKFLOW}/dispatches`, { method: 'POST', body: JSON.stringify({ ref: env.GITHUB_BRANCH || 'main', inputs: { mode } }) });
        if (r.status !== 204) return json({ code: 'github_error', message: 'GitHub 작업을 시작하지 못했어요 (' + r.status + ').', detail: (await r.text()).slice(0, 300) }, 502);
        return json({ started: true, mode, since });
      }
      if (path === '/update/status' && req.method === 'GET') {
        if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return json({ code: 'not_configured' }, 503);
        const since = String(url.searchParams.get('since') || '').slice(0, 30);
        const q = `/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=5` + (since ? '&created=' + encodeURIComponent('>=' + since) : '');
        const r = await gh(env, q);
        if (!r.ok) return json({ code: 'github_error', message: 'GitHub 상태를 읽지 못했어요 (' + r.status + ').' }, 502);
        const j = await r.json();
        const run = (j.workflow_runs || [])[0];
        if (!run) return json({ status: 'waiting' });
        return json({ status: run.status, conclusion: run.conclusion, url: run.html_url, startedAt: run.run_started_at });
      }
      return json({ code: 'not_found' }, 404);
    } catch (e) {
      const code = e && e.code || 'error';
      const status = code === 'rate_limited' ? 429 : code === 'busy' ? 503 : 500;
      return json({ code, message: e && e.userMessage || '처리하지 못했어요. 잠시 후 다시 시도해 주세요.' }, status);
    }
  }
};

async function sameText(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let d = 0; for (let i = 0; i < u.length; i++) d |= u[i] ^ v[i];
  return d === 0;
}

// 하루 사용 횟수 제한 (KV 바인딩 LIMITS가 있을 때만)
async function underLimit(env, kind, max) {
  if (!env.LIMITS) return true;
  const day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const key = `n:${kind}:${day}`;
  const n = +(await env.LIMITS.get(key)) || 0;
  if (n >= max) return false;
  await env.LIMITS.put(key, String(n + 1), { expirationTtl: 2 * 86400 });
  return true;
}

function gh(env, path, init = {}) {
  return fetch(`https://api.github.com/repos/${env.GITHUB_REPO}${path}`, {
    ...init,
    headers: {
      'authorization': 'Bearer ' + env.GITHUB_TOKEN,
      'accept': 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'price-app-worker',
      'content-type': 'application/json'
    }
  });
}

function fail(code, userMessage) { const e = new Error(code); e.code = code; e.userMessage = userMessage; return e; }

async function claude(env, messages, { tools, maxTokens = 2000 } = {}) {
  let msgs = messages, last = null;
  for (let turn = 0; turn < 4; turn++) {
    const r = await fetch(API, {
      method: 'POST',
      headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: env.MODEL || DEFAULT_MODEL, max_tokens: maxTokens, messages: msgs, ...(tools ? { tools } : {}) })
    });
    if (r.status === 429) throw fail('rate_limited', '요청이 많아요. 잠시 후 다시 시도해 주세요.');
    if (r.status === 529 || r.status >= 500) throw fail('busy', 'AI 서버가 바빠요. 잠시 후 다시 시도해 주세요.');
    if (!r.ok) {
      const t = await r.text();
      if (r.status === 400 && /image/i.test(t)) throw fail('image_rejected', '이 사진은 읽을 수 없어요.');
      if (r.status === 401 || r.status === 403) throw fail('not_configured', 'Claude API 키가 맞지 않아요.');
      if (/credit|billing/i.test(t)) throw fail('not_configured', 'Claude API 크레딧이 부족해요.');
      throw fail('error', 'AI 요청이 실패했어요 (' + r.status + ').');
    }
    last = await r.json();
    if (last.stop_reason !== 'pause_turn') break;
    msgs = [...msgs, { role: 'assistant', content: last.content }];
  }
  const text = (last.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  return parseJson(text);
}

function parseJson(text) {
  const t = String(text || '').replace(/```(?:json)?/g, '');
  const i = t.indexOf('{'), j = t.lastIndexOf('}');
  if (i < 0 || j <= i) throw fail('bad_output', '결과를 읽지 못했어요. 다시 시도해 주세요.');
  try { return JSON.parse(t.slice(i, j + 1)); }
  catch (e) { throw fail('bad_output', '결과를 읽지 못했어요. 다시 시도해 주세요.'); }
}

const SHAPE = `{"found":true,"brand":"브랜드","model":"모델명","detail":"소재·색상·금속 색 등 특징","sub":"bag","confidence":"high","reason":"판단 근거 한 문장","candidates":[{"brand":"브랜드","model":"모델명(사이즈 포함)","sub":"bag","catalogIndex":null}]}`;

async function runAi(env, body) {
  const kind = body && body.kind;
  const list = String((body && body.list) || '').slice(0, 14000);
  const rules = `아래는 앱에 등록된 대표 제품 목록이야 (번호: 브랜드 제품명 [종류]).
${list}

규칙:
- 목록에 같은 모델·사이즈가 있으면 catalogIndex에 그 번호를, 없으면 null을 넣어.
- 사이즈나 소재를 확신할 수 없으면 후보에 사이즈별로 나눠 넣어.
- 알아볼 수 없으면 found를 false로 하고 reason에 이유나 더 필요한 정보를 적어.
- 모든 글은 한국어로.

JSON만 출력해. 다른 글은 쓰지 마.
${SHAPE}
sub는 ${SUBS} 중 하나. confidence는 high, medium, low 중 하나. candidates는 가능성 높은 순서로 1~3개.`;

  if (kind === 'photo') {
    const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(String(body.image || ''));
    if (!m) throw fail('image_rejected', '사진을 읽지 못했어요.');
    const prompt = `너는 명품 제품을 알아보는 도우미야. 첨부한 사진 속 제품이 어느 브랜드의 어떤 모델인지 알아내.
로고, 전체 형태, 퀼팅·패턴, 금속 장식, 잠금장치, 각인 등 사진에 보이는 단서로 판단해. 정품 여부는 판단하지 마.

${rules}`;
    return claude(env, [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } }, { type: 'text', text: prompt }] }]);
  }
  if (kind === 'tag') {
    const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(String(body.image || ''));
    if (!m) throw fail('image_rejected', '사진을 읽지 못했어요.');
    const prompt = `너는 일본 매장 가격표·영수증을 읽는 도우미야. 첨부한 사진에서 제품과 가격을 읽어.
- 가격은 엔화 숫자만. 가격표에 税込(세금 포함)와 税抜(세전)가 같이 있으면 税込 가격을 priceYen에, taxIncluded는 true.
- 세전 가격만 보이면 그 값을 priceYen에 넣고 taxIncluded는 false. 알 수 없으면 null.
- 영수증이면 해당 제품 한 줄의 금액을 읽어. 합계만 보이면 합계를 읽고 reason에 그렇게 적어.
- 브랜드·제품명은 가격표의 글자(영문·일본어)나 사진 속 제품으로 판단해. 모르면 빈 칸.
- 아래 목록에 같은 제품이 있으면 catalogIndex에 번호, 없으면 null.
- 숫자를 추측하지 마. 안 보이면 priceYen은 null.

목록 (번호: 브랜드 제품명 [종류]):
${list}

JSON만 출력해:
{"found":true,"brand":"","model":"","sub":"jewel","priceYen":0,"taxIncluded":true,"catalogIndex":null,"confidence":"high","reason":"한 문장"}
sub는 ${SUBS} 중 하나.`;
    return claude(env, [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } }, { type: 'text', text: prompt }] }]);
  }
  if (kind === 'search') {
    const q = String(body.q || '').trim().slice(0, 120);
    if (!q) throw fail('error', '검색어를 넣어 주세요.');
    const prompt = `너는 명품 제품을 찾아 주는 도우미야. 사용자가 찾는 제품을 설명했어: "${q}"
이 설명에 맞는 브랜드와 모델을 알아내. 줄임말, 별명, 영어·일본어 표기, 오타도 감안해.
확실하지 않으면 web_search로 확인해(최대 2번). 확인되지 않은 건 지어내지 마.

${rules}`;
    return claude(env, [{ role: 'user', content: prompt }], { tools: [{ type: WEB_SEARCH, name: 'web_search', max_uses: 2 }], maxTokens: 2500 });
  }
  throw fail('error', '알 수 없는 요청이에요.');
}
