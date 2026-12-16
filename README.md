# 일본 vs 한국 명품 가격 비교 — 독립 웹사이트 (모든 기능)

Claude 계정 없이 누구나 링크로 열고, 휴대폰 홈 화면에 앱처럼 설치해서 쓰는 버전입니다.

| 기능 | 누가 쓰나 | 비용 |
| --- | --- | --- |
| 가격 비교·구매 전략·랭킹·즐겨찾기 | 링크가 있는 누구나 | 무료 |
| 📷 사진으로 제품 찾기 | AI 암호를 아는 사람 | 1회 약 10원 안팎 |
| 🔍 AI로 제품 찾기 (웹 검색) | AI 암호를 아는 사람 | 1회 약 50~100원 |
| 🔄 지금 업데이트하기 (가격·백화점·소식) | AI 암호를 아는 사람 | 1회 약 300~700원 |
| 매일 아침 자동 업데이트 (환율·가격·백화점·소식) | 자동 | 하루 1회 위와 같음 (월 1~2만 원) |
| 평일 오후 환율 업데이트 | 자동 | 무료 |

비용은 Claude API 요금 기준 대략치예요. Anthropic 콘솔에서 **월 사용 한도**를 걸어 두면 그 이상은 나가지 않습니다.

## 구성
```
휴대폰/PC ──> GitHub Pages (이 사이트, 무료)
     │
     └─ AI 기능 ──> Cloudflare Worker (AI 서버, 무료) ──> Claude API (사용한 만큼 결제)
                                         └─ 업데이트 버튼 ──> GitHub Actions (무료) ──> data.json 갱신 → 사이트 자동 반영
```
API 키는 웹페이지가 아니라 Cloudflare와 GitHub의 비밀 저장소에만 들어가서, 사이트를 보는 사람은 키를 볼 수 없어요.

---

## 1단계. GitHub에 사이트 올리기 (약 10분)
1. github.com 가입 → 오른쪽 위 **+ → New repository** → 이름 예: `price-app`, **Public** → **Create repository**
2. **uploading an existing file** → 압축 푼 폴더 안의 **모든 파일·폴더**를 끌어다 놓기 → **Commit changes**
   - `.github` 폴더와 `.nojekyll`은 숨김 파일이라 안 보일 수 있어요. 숨김 파일 보기를 켜고 꼭 함께 올리세요.
     (맥: Finder에서 `Cmd + Shift + .` / 윈도우: 탐색기 → 보기 → 숨긴 항목)
3. 저장소 **Settings → Pages** → Source를 **GitHub Actions**로 선택
4. **Actions** 탭 → 왼쪽 **데이터 업데이트** → **Run workflow** → mode `fx` → 초록 버튼
5. 1~2분 뒤 `https://아이디.github.io/price-app/` 이 열리면 성공. (이 단계까지만 해도 가격 비교와 환율 자동 업데이트는 됩니다.)

## 2단계. Claude API 키 만들기
1. **console.anthropic.com** 가입 (claude.ai 구독과는 별개)
2. **Billing**에서 카드 등록 후 크레딧 충전 (소액부터 가능)
3. **Limits**에서 월 사용 한도 설정 (예: 30달러) ← 꼭 해 두세요
4. **API Keys → Create Key** → 나온 키(`sk-ant-...`)를 복사해 둡니다. 다시 볼 수 없어요.
5. GitHub 저장소 **Settings → Secrets and variables → Actions → New repository secret**
   - Name: `ANTHROPIC_API_KEY` / Secret: 복사한 키 → **Add secret**

이제 매일 08:47(한국 시간)에 제품 가격·백화점 정보·소식도 자동 업데이트됩니다.
바로 확인하려면 Actions → 데이터 업데이트 → Run workflow → mode `update`.

## 3단계. 업데이트 버튼용 GitHub 토큰
1. GitHub 오른쪽 위 프로필 → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**
2. Token name: `price-app-update`, Expiration: 1년(만료되면 같은 방법으로 다시 만들어 4단계 값을 바꿔 주세요)
3. **Repository access → Only select repositories →** `price-app`
4. **Permissions → Repository permissions → Actions: Read and write**
5. **Generate token** → `github_pat_...` 복사

## 4단계. Cloudflare에 AI 서버 만들기 (무료)
1. **dash.cloudflare.com** 가입 → 왼쪽 **Workers & Pages → Create → Create Worker**
2. 이름 `price-ai` → **Deploy** → **Edit code**
3. 기존 코드를 모두 지우고 `worker/worker.js` 내용을 붙여넣기 → **Deploy**
4. Worker 화면 **Settings → Variables and Secrets → Add**로 아래 5개 추가

| 이름 | 종류 | 값 |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | Secret | 2단계의 `sk-ant-...` |
| `APP_PASSWORD` | Secret | AI 기능 암호 (가족·지인에게 알려줄 암호) |
| `GITHUB_TOKEN` | Secret | 3단계의 `github_pat_...` |
| `GITHUB_REPO` | Text | `아이디/price-app` |
| `ALLOWED_ORIGIN` | Text | `https://아이디.github.io` (끝에 / 없이) |

5. Worker 주소(예: `https://price-ai.아이디.workers.dev`) 뒤에 `/health`를 붙여 열어 보세요.
   `{"ok":true,"ai":true,"password":true,"update":true}` 이면 준비 완료.

**선택: 하루 사용 횟수 제한** (암호가 새어 나가도 요금 폭탄 방지)
- **Storage & Databases → KV → Create** 이름 `price-limits`
- Worker **Settings → Bindings → Add → KV namespace**, 변수 이름 `LIMITS`, 방금 만든 것 선택
- 기본 한도: AI 하루 60회, 업데이트 버튼 하루 6회. 바꾸려면 Text 변수 `DAILY_AI_LIMIT`, `DAILY_UPDATE_LIMIT` 추가

## 5단계. 사이트와 AI 서버 연결
1. GitHub 저장소에서 `config.json` → 연필 아이콘(Edit)
2. 내용을 `{"aiEndpoint": "https://price-ai.아이디.workers.dev"}` 로 바꾸고 **Commit changes**
3. 1~2분 뒤 사이트를 새로 열고 **조건 탭 → AI 기능 암호 입력하기**에 `APP_PASSWORD` 입력

이제 물건 추가 화면에 **📷 사진으로 제품 찾기**, **AI로 찾아 보기 (웹 검색)**, 조건 탭에 **🔄 지금 업데이트하기**가 보여요.

## 휴대폰에 앱처럼 설치
- **아이폰**: Safari로 사이트 열기 → 공유 → **홈 화면에 추가**
- **안드로이드**: Chrome으로 열기 → 메뉴(⋮) → **앱 설치**

---

## 업데이트는 이렇게 동작해요
- Claude가 웹 검색으로 최근 소식·가격 변동·백화점 쿠폰/수수료 변경을 찾습니다.
- **출처 주소(URL)가 있는 값만** 반영하고, 추정값은 넣지 않아요. 가격은 기존 값의 0.6~1.6배를 벗어나면 버립니다.
- 업데이트 직전 데이터는 `data.prev.json`에 남아서, 앱의 **되돌리기** 버튼으로 한 번 되돌릴 수 있어요.
- 소식마다 출처 링크가 붙어서 앱에서 바로 원문을 확인할 수 있어요.
- 바뀐 내용은 GitHub 저장소의 커밋 기록(`데이터 업데이트 ...`)에도 남습니다.

## 자주 묻는 것
- **암호를 바꾸고 싶어요** → Cloudflare Worker의 `APP_PASSWORD` 값을 바꾸면 끝. 기존 기기는 다음 사용 때 새 암호를 물어봐요.
- **모델을 바꾸고 싶어요** → 기본은 `claude-sonnet-5-5`. 더 싸게 쓰려면 Worker 변수와 GitHub **Settings → Secrets and variables → Actions → Variables**에 `MODEL` = `claude-haiku-5-5`를 추가하세요. 사진 인식 정확도는 조금 떨어질 수 있어요.
- **업데이트가 실패했어요** → 앱의 ‘자세히 보기’ 또는 GitHub Actions 탭에서 빨간 작업을 열면 이유가 보여요. 대부분 API 크레딧 부족이나 키 오타입니다.
- **GitHub에서 push 권한 오류가 나요** → Settings → Actions → General → Workflow permissions를 **Read and write**로.
- **데이터를 직접 고치고 싶어요** → `data.json`을 GitHub에서 직접 수정하면 자동으로 사이트에 반영돼요.
- **환율이 은행 고시와 조금 달라요** → 자동 환율은 무료 공개 서비스의 시장 환율이라 은행 매매기준율과 0.5% 안팎 차이가 날 수 있어요.
- 사용자가 넣은 물건·즐겨찾기·조건은 각자의 기기에만 저장돼요.

## 파일 설명
| 파일 | 하는 일 |
| --- | --- |
| `index.html` | 앱 본체 |
| `data.json` | 환율·세율·대표 제품·백화점·소식 (자동 업데이트 대상) |
| `config.json` | AI 서버 주소 |
| `manifest.webmanifest`, `sw.js`, `icons/` | 홈 화면 설치, 오프라인 실행 |
| `worker/worker.js` | Cloudflare에 붙여넣는 AI 서버 코드 |
| `scripts/update-fx.mjs` | 환율 업데이트 |
| `scripts/update-data.mjs` | 제품 가격·백화점·소식 업데이트 (Claude API + 웹 검색) |
| `.github/workflows/update.yml` | 자동 실행 일정과 사이트 배포 |
