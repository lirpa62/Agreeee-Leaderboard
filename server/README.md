# 기록 제출 · 검토 서버

리더보드 기록 등록 요청을 받고, 관리자가 검토해 `data.js` 에 반영하는 서버입니다.

## 설계 원칙

**공개 리더보드는 이 서버를 거치지 않습니다.** Netlify 정적 파일이 그대로 서빙합니다.
승인 시 서버가 DB 가 아니라 `data.js` 를 고치고 Git 에 커밋하면, Netlify 가 이를 감지해
자동 배포합니다. 덕분에

- 공개 트래픽은 100% Netlify 가 받아 OCI 프리티어에 부하가 없고
- 서버가 죽어도 리더보드는 계속 서비스되며
- 데이터 이력이 Git 에 남습니다.

## 실행

```bash
cd server
npm install
cp .env.example .env   # ADMIN_PASSWORD, SESSION_SECRET 반드시 변경
node src/server.js
```

- 제출 API: `POST /api/submissions`
- 채널 조회: `GET /api/channel?url=...` 또는 `?name=...`
- 관리자 화면: `/admin/`

## 환경 변수

| 이름 | 설명 |
| --- | --- |
| `ADMIN_PASSWORD` | 관리자 비밀번호 (필수) |
| `SESSION_SECRET` | 세션 서명 키 (필수, 긴 랜덤 문자열) |
| `PORT` | 포트 (기본 3000) |
| `DATA_JS_PATH` | `data.js` 경로 (기본 `../data.js`) |
| `ALLOWED_ORIGINS` | CORS 허용 출처 (쉼표 구분) |
| `GIT_AUTO_COMMIT` | 승인 시 자동 커밋 (기본 false) |
| `GIT_AUTO_PUSH` | 커밋 후 자동 푸시 (기본 false) |
| `TURNSTILE_SITE_KEY` | 캡차 사이트 키 (공개값) |
| `TURNSTILE_SECRET` | 캡차 시크릿 키 |
| `TURNSTILE_HOSTNAMES` | 기록 등록 토큰의 허용 프런트엔드 hostname (쉼표 구분) |
| `TURNSTILE_ADMIN_HOSTNAMES` | 관리자 로그인 토큰의 허용 hostname |
| `ADMIN_ORIGIN` | 패스키 등록·인증을 허용할 관리자 HTTPS Origin |
| `DISCORD_WEBHOOK_URL` | Discord 알림 웹훅 (비우면 비활성화) |
| `ADMIN_PUBLIC_URL` | 알림에 표시할 관리자 화면 주소 |

처음에는 `GIT_AUTO_COMMIT=false` 로 두고 `git diff` 로 결과를 확인한 뒤,
익숙해지면 켜시길 권합니다.

## 관리자 로그인과 패스키 MFA

관리자 로그인은 비밀번호·Turnstile 확인 후 **패스키의 지문·Face ID·PIN 인증**을
요구합니다. 패스키 확인 전에는 관리자 API를 사용할 수 있는 세션을 발급하지 않습니다.
Turnstile 위젯의 허용 도메인에 `agreeee-api.duckdns.org`를 포함해야 합니다.

```ini
TURNSTILE_ADMIN_HOSTNAMES=agreeee-api.duckdns.org
ADMIN_ORIGIN=https://agreeee-api.duckdns.org
```

- 기록 등록은 `record_submission`, 관리자 로그인은 `admin_login` action과 각자의
  허용 hostname을 검증합니다. 제출용 토큰을 관리자 로그인에 재사용할 수 없습니다.
- 패스키의 공개 키·카운터·등록 코드는 `data/admin-auth.db`에 저장합니다.
  등록 코드는 원문 대신 해시만 보관하며 30분 뒤 만료되고 첫 등록 후 폐기됩니다.
  패스키 개인 키는 서버에 저장하지 않습니다. `data/` 전체를 접근 제한된 위치에 백업하세요.
- `/admin/security.html`에서 예비 패스키를 추가할 수 있습니다. 추가 등록 전에도
  기존 패스키 인증을 다시 요구합니다.
- `ADMIN_ORIGIN`의 hostname이 패스키 RP ID입니다. 관리자 도메인을 변경하면
  새 도메인에서 패스키를 다시 등록해야 합니다.

### 최초 등록 (SSH 관리자만)

서버에서 임의 코드를 생성하고 표준 입력으로 설정 도구에 전달합니다.
실행 중인 API는 잠시 중지하고, 설정 후 다시 시작합니다. 기존 비밀번호는 바꾸지 않습니다.

```bash
cd ~/agreeee_leaderboard/server
sudo systemctl stop agreeee-server
umask 077
admin_setup_code=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')
printf '%s' "$admin_setup_code" | node scripts/admin-mfa-setup.js
printf '%s\n' "$admin_setup_code" > data/admin-setup-code.txt
unset admin_setup_code
sudo systemctl start agreeee-server
```

본인 브라우저에서 `/admin/login.html`을 열어 비밀번호·Turnstile을 통과한 뒤
`data/admin-setup-code.txt`의 코드를 입력하고 패스키를 등록합니다. 등록 후 코드 파일은
삭제하세요. 설정 도구는 `.env`가 Git에서 제외되어 있지 않으면 중단합니다.
`SESSION_SECRET`도 새로 생성하므로 기존 로그인은 모두 해제됩니다.

### 패스키 분실 시 복구 (SSH 관리자만)

위 최초 등록 절차에서 `node scripts/admin-mfa-setup.js --reset`을 사용합니다.
**등록된 패스키를 모두 초기화하고 기존 세션을 무효화**합니다. 기존 인증 DB와
환경 설정은 Git 대상이 아닌 위치에 백업됩니다. 비밀번호만으로 MFA를 해제하는
공개 복구 API는 제공하지 않습니다.

## 팔로워 자동 확인

치지직 비공식 API 로 팔로워 수를 조회합니다. 실측 확인 사항:

- 쿠키/인증 없이 호출 가능하나 **브라우저 User-Agent 헤더가 필수**입니다.
- 응답의 `followerCount` 를 사용합니다.

**한계 — 반드시 이해하고 쓰세요.**

1. API 가 주는 값은 **'현재'** 팔로워입니다.
   클리어 시점에 기준 미만이었더라도 현시점에 기준을 넘으면 등록 가능하므로,
   현재 값만으로 판정합니다.
2. 이름 검색은 오매칭 위험이 있습니다. 실제로 `슈네1` 을 검색하면
   팔로워 1명짜리 `슈네11` 이 나오고, `풍월량` 은 252,158명과 22명 두 채널이 잡힙니다.
   따라서 **채널 URL 을 받는 것이 가장 안전**하며, 이름만으로는 후보를 보여주고
   사람이 고르게 합니다.
3. 비공식 API 라 예고 없이 바뀔 수 있습니다. 조회에 실패해도 **제출 자체는 접수**되며,
   관리자 화면에 '확인 필요' 로 표시됩니다.

## 운영 시 확인할 것

- `ADMIN_PASSWORD` 를 반드시 변경하고, HTTPS 뒤에서 운영하세요
  (쿠키에 `Secure` 가 붙도록 `NODE_ENV=production` 설정).
- `data/` (SQLite) 는 Git 에 올라가지 않습니다. 백업을 따로 챙기세요.

## 캡차 (Cloudflare Turnstile)

공개 폼이라 무차별 제출을 막기 위해 Turnstile 을 사용합니다. 무료이고
대부분의 사용자는 클릭조차 하지 않습니다.

**설정 방법**

1. [Cloudflare 대시보드](https://dash.cloudflare.com) → Turnstile → 사이트 추가
2. 도메인에 리더보드 주소(`agreeee-leaderboard.netlify.app`)를 등록
3. 발급된 키를 `.env` 에 넣습니다.

```
TURNSTILE_SITE_KEY=0x4AAAAAAA...
TURNSTILE_SECRET=0x4AAAAAAA...
TURNSTILE_HOSTNAMES=agreeee-leaderboard.netlify.app,nowloading-leaderboard.pages.dev
```

사이트 키는 서버가 `GET /api/config` 로 내려주므로 폼 코드를 고칠 필요가 없습니다.

**동작**

- 로컬 개발에서 시크릿이 없을 때만 검증을 건너뜁니다.
  `NODE_ENV=production`에서는 시크릿 또는 허용 hostname 설정이 없으면 제출을 거부합니다.
- Siteverify의 `success === true`와 함께 `action=record_submission`,
  `TURNSTILE_HOSTNAMES`에 포함된 `hostname`을 확인합니다. 운영에서는
  `localhost`와 루프백 주소로 발급된 토큰을 허용하지 않습니다.
- 검증은 다른 모든 처리보다 **먼저** 수행합니다. 봇이 치지직 API 조회나
  DB 쓰기를 유발하지 못하게 하기 위함입니다.
- Cloudflare 검증 서버에 연결하지 못하면 **제출을 거부**합니다.
  (실패 시 통과시키면 캡차가 무력화되므로)
- Turnstile 토큰은 1회용이라, 제출 실패 시 폼이 자동으로 재발급받습니다.

**로컬 테스트용 키** (Cloudflare 공식 제공)

| 용도 | 사이트 키 | 시크릿 키 |
| --- | --- | --- |
| 항상 통과 | `1x00000000000000000000AA` | `1x0000000000000000000000000000000AA` |
| 항상 차단 | `2x00000000000000000000AB` | `2x0000000000000000000000000000000AA` |

테스트 키를 쓰면 위젯이 더미로 렌더링되며 "테스트 전용입니다" 문구가 표시됩니다.

## Discord 알림

새 제출이 들어오면 관리자 화면을 직접 열어보지 않아도 알 수 있도록
Discord 웹훅으로 알림을 보냅니다.

**설정 방법**

1. Discord 서버 → 서버 설정 → 연동 → 웹후크 → **새 웹후크**
2. 알림을 받을 채널을 고르고 **웹후크 URL 복사**
3. `.env` 에 넣습니다.

```ini
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...
ADMIN_PUBLIC_URL=https://api.example.com/admin/
```

**알림 종류**

| 상황 | 내용 |
| --- | --- |
| 새 제출 | 스트리머·리그·기록·채널 확인 결과·자동 판정·증빙 링크, 관리자 화면 주소 |
| 승인 / 반려 | 처리 결과와 메모, Git 커밋 여부 |
| 승인 취소 | 삭제 사유(오등록/캐주얼 모드)와 Git 커밋 여부 |
| 어뷰징 의심 | 10분 내 거부가 12건을 넘으면 **한 번만** 경고 |

**동작 원칙**

- **알림 실패가 제출을 막지 않습니다.** 웹훅 서버가 죽어 있어도 제출은
  정상 접수되며(실측 응답 0.2초), 서버 로그에 경고만 남습니다.
- 전송은 요청 흐름을 막지 않고 큐에 쌓아 순차 처리하며,
  Discord 레이트리밋을 피하려 최소 1.2초 간격을 둡니다.
- 어뷰징 경고는 10분 창당 한 번만 보내 도배를 방지합니다.
- `DISCORD_WEBHOOK_URL` 이 없으면 조용히 비활성화됩니다.

## 발행 (Netlify 배포 크레딧 절약)

Netlify 는 **production 배포 1회당 15 크레딧**을 소모합니다(기본 제공 300).
승인할 때마다 푸시하면 승인 10건 = 배포 10회 = 150 크레딧이 나갑니다.

그래서 승인/승인취소 시에는 `data.js` 만 고쳐 두고, **커밋·푸시는 모아서
한 번에** 합니다. 승인 10건이라도 발행 1회면 15 크레딧입니다.

**흐름**

1. 승인 → `data.js` 즉시 수정 (커밋 없음, 미발행으로 기록)
2. 관리자 화면 상단에 `N건이 리더보드에 아직 반영되지 않았습니다` 표시
3. `🚀 발행하기` → 미발행 건 전체를 **하나의 커밋**으로 묶어 푸시
4. Netlify 배포 1회 실행

Discord 알림에도 승인/취소마다 미발행 건수가 함께 표시되어
발행을 잊지 않게 합니다.

**주의**

- 발행 전까지는 `data.js` 가 수정돼 있어도 **리더보드에 반영되지 않습니다.**
- `GIT_AUTO_PUSH=false` 면 커밋만 되고 푸시는 직접 하셔야 합니다.
  (관리자 화면에도 그렇게 안내됩니다)
- 승인 취소는 발행 여부와 무관하게 항상 발행 대상이 됩니다.
  이미 발행된 기록을 취소하면 '삭제'가 새 변경으로 잡혀 다시 미발행이 됩니다.

## 자동 배포 (GitHub 웹훅)

푸시할 때마다 서버에 SSH 로 들어가 `git pull` + 재시작을 하지 않아도
되도록, GitHub push 웹훅을 받아 서버가 스스로 갱신하게 할 수 있습니다.

**설정 방법**

1. 시크릿을 만들어 `.env` 에 넣습니다.

```bash
openssl rand -hex 32          # 출력값을 아래 두 곳에 같이 사용
```

```ini
GITHUB_WEBHOOK_SECRET=<위에서 만든 값>
DEPLOY_BRANCH=main
```

2. 유닛 파일을 시스템에 설치합니다.

⚠ `git pull` 은 저장소의 파일만 바꿉니다. `/etc/systemd/system/` 에
설치된 유닛은 그대로이므로 직접 복사해야 반영됩니다.
`NoNewPrivileges=true` 가 남아 있으면 서비스 안에서 `sudo` 가 아예
동작하지 않아 자동 재시작이 실패합니다.

```bash
sudo cp ~/agreeee_leaderboard/server/deploy/agreeee-server.service \
  /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl restart agreeee-server
```

3. `sudo` 비밀번호 없이 재시작할 수 있게 허용합니다.

```bash
echo "$USER ALL=(root) NOPASSWD: /usr/bin/systemd-run, /bin/systemctl restart agreeee-server" \
  | sudo tee /etc/sudoers.d/agreeee-deploy
sudo chmod 440 /etc/sudoers.d/agreeee-deploy
sudo visudo -c   # 문법 확인 (틀리면 sudo 가 전부 막히므로 꼭 확인)
```

4. GitHub 저장소 → Settings → Webhooks → **Add webhook**

| 항목 | 값 |
| --- | --- |
| Payload URL | `https://<도메인>/api/deploy` |
| Content type | `application/json` |
| Secret | 1번에서 만든 값 |
| Events | Just the push event |

5. 서버를 재시작하면 적용됩니다.

**동작**

- 서명(`X-Hub-Signature-256`)을 검증해 GitHub 이 보낸 요청만 처리합니다.
  **`GITHUB_WEBHOOK_SECRET` 이 없으면 엔드포인트 자체가 등록되지 않습니다.**
- `DEPLOY_BRANCH` 가 아닌 브랜치 푸시는 무시합니다.
- `git fetch` 후 **rebase** 로 받습니다. 서버가 발행하며 만든 커밋이
  아직 푸시되지 않았을 수 있어 단순 pull 은 분기 상태에서 실패합니다.
- `server/` 가 바뀐 경우에만 재시작하고, `package.json` 이 바뀌었으면
  `npm ci` 를 먼저 실행합니다. 정적 파일만 바뀌었다면 아무것도 하지 않습니다.
- 동시 실행을 막기 위해 `flock` 으로 잠급니다.

**수동 실행**

```bash
bash ~/agreeee_leaderboard/server/deploy/auto-deploy.sh
```

## Netlify 배포 건너뛰기

이 저장소에는 공개 리더보드와 서버가 함께 있습니다. `server/` 만 바뀐
커밋까지 배포하면 크레딧이 낭비되므로(1 deploy = 15 credits),
루트의 `netlify.toml` 에서 그런 커밋의 빌드를 건너뜁니다.

건너뛰는 경로: `server/`, `screenshots/`, `README.md`,
`THIRD_PARTY_NOTICES.md`, `LICENSE`, `LICENSES/`, `.github/`

`data.js` 나 `index.html` 등 공개 사이트 파일이 하나라도 바뀌면 정상 배포됩니다.

## 여러 게임 지원

전작은 기존 API·DB·Netlify 배포를 유지합니다. NowLoading은 같은 OCI 서버에서
별도 `/api/nowloading` API와 `nowloading.db`를 사용하고 Cloudflare Pages로 배포합니다.

```ini
NOWLOADING_ENABLED=true
NOWLOADING_DATA_JS_PATH=/home/ubuntu/nowloading_leaderboard/data.js
NOWLOADING_REPO_DIR=/home/ubuntu/nowloading_leaderboard
```

기본값은 비활성화입니다. 활성화하기 전에 아래 도구와 전용 Git 저장소를 준비합니다.

```bash
sudo apt-get install --no-install-recommends ffmpeg tesseract-ocr tesseract-ocr-kor python3-pil python3-numpy
```

NowLoading 저장소에는 해당 저장소에만 쓰기 가능한 SSH 배포 키를 설정합니다.
발행기는 전작의 전역 Git 설정을 사용하지 않습니다. 원격 main을 가져와 리베이스한
뒤 일반 푸시하며, 충돌·실패 시 강제 푸시 없이 오류를 남기고 재시도합니다.
두 게임의 저장소와 DB를 함께 백업해야 합니다.

공개 기록의 `listedAt`은 최초 발행 시각입니다. 성공한 발행의 공개 목록에 포함된
기록만 DB의 `first_published_at`에 고정하고, 링크·색상·시간 수정이나 재발행으로 갱신하지 않습니다.
더 빠른 새 제출은 별도 기록 ID이므로 새 시각을 갖습니다. 공개 최고 기록으로 선택되지 않은
느린 제출은 시각을 시작하지 않습니다. 기존 DB는 가장 이른 승인 이력(없으면 발행 시각)으로
보수적으로 이관해 최근 편집으로 오래된 기록이 NEW가 되지 않게 합니다.
공개 manifest의 `recordSchema: 2`가 없는 배포는 한 번 다시 발행해 시각을 포함합니다.
프런트엔드는 이 값으로 24시간 NEW 배지를 표시하고 클리어 날짜는 사용하지 않습니다.

| 경로 | 기능 |
| --- | --- |
| `GET /api/nowloading/config` | 접수 활성화 여부·공개 Turnstile 키 |
| `POST /api/nowloading/submissions` | Turnstile 확인 후 비동기 판독 접수 |
| `GET /api/nowloading/submissions/:id` | 접수·검토·Git 발행 상태 |
| `POST /api/nowloading/submissions/:id/evidence` | 소유 토큰·새 Turnstile 인증 후 배지 클립 추가 |
| `GET /api/nowloading/pending` | 공개 검토 대기 목록 |
| `/admin/nowloading.html` | 기존 패스키 MFA로 보호되는 NowLoading 관리 화면 |
| `/api/admin/nowloading/*` | 관리자 승인·반려·재판독·등재 취소·기록 수정·즉시 발행 |
| `POST /api/admin/nowloading/entries/:id/edit` | 버전 확인 후 시간·날짜·리그·배지·노풍선 재도전·색상·증빙 수정 |

Discord에는 접수 후 판독 결과도 알립니다. 자동 승인은 반영 대기 상태와 증빙 링크,
관리자 확인이 필요한 결과는 검토 사유와 관리자 화면 링크를 제공합니다.
다시보기만 제출한 기록은 접수 알림 자체를 `관리자 승인 필요`로 보내 중복 발송하지 않습니다.
판독 결과가 저장된 뒤 한 번 전송하며, 조회·새로고침·재시작으로 과거 알림을 재전송하지 않습니다.
명시적으로 재판독한 경우에는 새 결과를 알리고, 판독 대기 기록이 수정되어 수동 검토로 옮겨진
경우에도 알립니다. 관리자 선승인 뒤 늦게 도착한 OCR 결과는 알리지 않습니다.
알림 장애는 승인·접수·발행을 막지 않으며 기존 웹훅과 전송 큐를 함께 사용합니다.

관리 화면에는 대기·승인·반려 탭, 리그·스트리머 검색과 링크 관리 화면이 있습니다.
판독 대기·자동 판독 중에도 `증빙 확인 후 바로 승인`으로 관리자가 먼저 승인할 수 있습니다.
관리자가 시간·필수 배지·채널·팔로워 조건을 확인하고 승인하며, 기존 관리자 인증·동일 출처·
편집 버전 검사를 유지하고 관리자 승인 사유를 남깁니다. 뒤늦게 도착한 OCR 결과나 실행 오류는
수동 승인 상태·메모·발행 버전을 덮어쓰지 않습니다. 승인 후에는 기존 발행 주기로 반영합니다.
링크 관리에서 시간 클립·배지 클립·다시보기를 바로 추가·교체·삭제하고 열 수 있습니다.
증빙은 최소 하나를 남겨야 합니다. 기록 수정 창에서는 시간·클리어 날짜·리그·배지·
노풍선 재도전 여부와 색상도 변경할 수 있습니다. 채널 ID와 이름은 변경하지 않습니다.

수정 API는 기존 관리자 인증·동일 출처 검사에 더해 편집 버전을 대조합니다.
다른 관리자 작업이 있었거나 OCR 판독 중이면 덮어쓰지 않고 409를 반환합니다.
판독 대기 기록을 수정하면 수동 검토로 옮기며, 자동 승인하지 않습니다.
승인 기록은 승인 상태를 유지하고 새 발행 revision으로 재반영합니다.
관리자가 수정한 기록은 자동 검증 표시를 해제하고, 수정 전후 값·사유를 audit에 남깁니다.
기존 OCR 결과는 이전 증빙의 판독 이력으로 보존하며 재판독하면 새 결과로 교체합니다.

클립이 있을 때만 FFmpeg로 프레임을 추출하고 Tesseract로 시간을 읽습니다.
판독기에 리그 종류만 전달하고, 풍선컵은 로딩 배지·명예의 전당은 본편 배지가 서로 다른
두 프레임에서 확인되면 반복 이미지 비교를 생략합니다. 결과 시간은 모든 표본에서 계속 읽어
뒤쪽의 상충하는 시간도 검토 대상으로 남깁니다. 배지 확인 이후 메뉴에서 배지 설명을 찾는
전체 화면 OCR도 생략하지만, 결과 시각이 보이는 검은 화면의 표제·숫자 검사는 유지합니다.
판독 제한은 기존처럼 클립당 240초입니다.
시간 초과·분석 도구 실패는 `OCR_TIMEOUT`·`OCR_PROCESS_FAILED`로 구분해 안내하며
판독 자체가 실패한 경우에는 배지가 없는 것으로 단정하거나 추가 배지 클립을 요구하지 않습니다.
이전 실패 이력도 공개 조회 시 같은 원칙으로 안내하고 원본 저장 이력과 관리자 메모는 보존합니다.
Pillow·NumPy로 배지의 이미지·크기·배치를 비교하므로 설명 문구가 없는 본편 배지도
인식합니다. 커서가 겹친 기존 배지와 커서 없는 배지를 별도 기준 이미지로 비교합니다.
제목줄은 기존 범위를 먼저 읽고 필요한 경우 파란 상단 테두리·여백으로 범위를 바꿔 재시도합니다.
버전 표기가 있는 거의 완전한 제목은
제한적인 글자 오독을 허용합니다. 전체 제목이 가려지면 계속 수동 검토합니다.
결과 시간은 표제 아래 숫자 줄을 잘라 흑백 반전·이진화하고, 기본 3개 임계값 중
2개 이상이 일치해야 프레임의 값으로 채택합니다. 일치 판독이 부족하거나 2개만
일치한 결과의 최고 신뢰도가 85 미만이면 더 낮은 임계값 2개로 보완 검사합니다.
그래도 일치 판독이 2개이고 신뢰도가 낮으면, 이진화하지 않은 원본 명암의 숫자
판독도 같은 값이어야 합니다. 원본 판독이 실패하거나 상충하면 해당 값을 채택하지
않습니다. 압축된 가는 흰 획과 스크롤 중 3/5 오독을 확인하기 위한 처리이며,
기존 신뢰도 하한·독립 프레임 조건은 유지합니다.
제출한 시간은 이 과정에 전달하지 않습니다.
같은 프레임의 중복 OCR 결과는 한 번만 기록하며 서로 다른 프레임 2개 이상이 필요합니다.
기본 검사는 2초 간격이며, 결과 시간이 한 프레임에서만 읽히면 해당 위치의 약 1.5초 구간을
초당 최대 8개, 총 12개 원본 프레임으로 추가 검사합니다. 기본 프레임과 추가 프레임의
디코딩된 RGB 픽셀을 비교해 동일 이미지를 중복 집계하지 않습니다. 픽셀이 다른
추가 프레임에서 시간이 일치하면 기본 프레임과 함께 2개 관측으로 인정합니다.
기본 이미지 비교가 불가능하면 추가 검사 자체에서 원본 프레임 2개를 요구합니다.
원본 프레임을 복제해 수를 늘리지 않으며,
상충하는 시간은 수동 검토로 남깁니다. 이미 시간 2개 이상이 확인된 클립은 추가 검사를 생략합니다.
설명 OCR은 보완 수단입니다. 작은 배지·압축·가림으로 확실하지 않으면
자동 승인하지 않습니다. 결과 시간과 배지가 여러 프레임에서 확인되고 입력 시간·
채널명·클립 소유 채널·현재 팔로워 3,000명 조건이 일치해야 합니다.

명예의 전당은 두 번째 본편 클리어 배지, 풍선컵은 첫 번째 Loading 배지 하나로
배지 조건을 충족합니다. 풍선컵의 본편·추가 엔딩·노풍선 재도전 체크 항목은
선택할 수 없습니다. 노풍선 재도전·선택 엔딩·판독 불확실 기록은 관리자 검토로
남깁니다. 풍선 숏컷 사용은 제출자가 확인하며 사후 검토 대상입니다.

다시보기만 제출하면 OCR 호출 없이 바로 관리자 수동 승인 대기로 보냅니다.
배지가 확인되지 않으면 관리자 승인까지 보류되며 추가 클립 안내를 표시합니다.
원래 제출 토큰의 SHA-256 해시와 새 Turnstile을 검증한 후 배지 클립만 추가할 수
있습니다. 검토 대기 중이며 배지 증빙이 부족한 기록에만 허용하고, 관리자 승인·
반려·취소된 기록은 변경하지 않습니다. 소유 토큰은 공개 조회 응답에 포함하지 않습니다.
자동 등재도 관리자 사후 확인으로 취소할 수 있습니다.

작업은 한 번에 한 건, 클립당 3분·150MiB로 제한합니다. 다운로드 60초,
클립 OCR 240초 제한이며 성공·실패 후 임시 파일을 정리합니다. 재시작 시 진행 중인
작업은 대기로 복구합니다. SQLite에 판독 결과와 관리자 처리 이력을 남깁니다.

승인·취소 변경은 30초 간격으로 묶어 `data.js`와 `records.json`을 생성하고 GitHub에 푸시합니다.
같은 채널·리그에서는 가장 빠른 승인 기록을 표시합니다. 클리어 날짜는 순위에
사용하지 않습니다. Git 발행 완료와 Pages 빌드 완료는 다른 상태입니다.
공개 Pages의 `records.json`에서 발행 버전과 기록 ID를 확인해야 상태 API가
`liveStatus=listed`를 반환합니다. 더 빠른 기록이 표시되면 `superseded`, 반영 전은
`waiting`입니다. 사용자 문구에는 Git·Pages를 표시하지 않습니다. 확인 결과는
10초간 캐시하고 동시 요청을 합칩니다. 실패 시 완료로 추정하지 않습니다.
프로필 주소는 검증 보고서 또는 발행 때 조회한 채널 정보에서 가져와 피드에
포함합니다. 방문자마다 프로필 조회 API를 호출하지 않습니다.
기존 DB도 다음 발행 주기에 확인 파일을 추가하며 승인 상태와 기록은 유지합니다.
발행 오류는 관리자 화면에서 확인하고 재시도할 수 있습니다.

`GET /api/nowloading/legacy`는 전작 기록이 있는 채널 ID 목록을,
`GET /api/nowloading/legacy/:channelId`는 해당 채널의 전작 기록을 반환합니다.
기존 `data.js`에서 명예의 전당·재도전·풍선컵·스피드런을 읽고 60초간 캐시합니다.
같은 이름이나 비슷한 닉네임으로 추정하지 않으며 채널 ID가 없는 기록은 연결하지
않습니다. DB와 전작 데이터는 변경하지 않는 읽기 전용 경로입니다.
순위의 앞·본인·뒤 스냅샷에는 해당 순위 기록의 공개 `clipUrl`도 포함합니다.
동일 채널의 다른 리그·이전 시도 클립을 가져오지 않으며, 스피드런은 순위에 선택된
최고 기록의 클립을 사용합니다. 안전한 HTTPS 증빙만 반환하고 없는 주소는 생략합니다.

전환 전 `/api/submissions?game=nowloading` 경로는 사용하지 않습니다.
기존 agreeee 클라이언트와 관리자 로그인·패스키는 그대로 유지합니다.


OCR 회귀 검증(운영 도구가 설치된 환경):

```bash
OMP_THREAD_LIMIT=1 OPENBLAS_NUM_THREADS=1 python3 -m unittest discover -s test -p 'ocr_regression_test.py'
```

테스트에는 게임 UI만 자른 공개 클립 표본을 사용합니다. `5:48:34`·`2:32:15`의 숫자
3/5 혼동, `7:12:28`의 가는 획 소실, `3:24:32` 스크롤 중의 3/5 오독,
한 개·두 개 배지, 제목·시간 표제 누락,
같은 프레임 중복과 보완 검사만으로 신뢰도 기준을 우회하지 않는지 검증합니다.
Tesseract가 없으면 실제 문자 판독 테스트는 건너뛰므로, 운영 환경에서 실행해야 합니다.


### NowLoading 스피드런과 최초 달성 배지

`kind=speedrun`은 시간·날짜와 HTTPS 치지직/유튜브 VOD, `vodStart`·`vodEnd`
(시:분:초, 소수점 둘째 자리까지 선택)를 받습니다. `gameTime.hundredths`는 0~99,
정규화한 `centiseconds`는 비교용 정수입니다. 클립은 받지 않고 관리자 검토로 즉시
접수하므로 OCR은 호출하지 않습니다. 시작 위치는 0 이상, 종료는 시작보다 늦어야 합니다.
스피드런은 세이브 전체 삭제·외부 타이머·새 게임 시작과 본편 엔딩 문구에서 종료를
관리자가 전체 VOD로 확인합니다. 진엔딩은 종료 조건이 아닙니다.

`GET /api/nowloading/speedrun/:channelId`는 해당 채널의 가장 빠른 승인 기록 또는
null을 반환하며 캐시하지 않습니다. 공개 제출은 현재 팔로워 3,000명 이상과 기존
승인 기록보다 짧은 시간을 확인한 뒤 저장합니다. 관리자 승인 직전에도 최신 기록과
대조하며 같거나 느리면 거부합니다. 관리자 시간 수정은 소수점과 VOD 구간을 보존합니다.

`first_achievements` 테이블은 main/ending/speedrun별 하나의 채널과 증빙 접수 ID를
저장합니다. 본편 최초는 운영자 지정으로 서논에게 부여하며 진엔딩 최초는 미정입니다.
첫 유효 스피드런 승인 시 최초 스피드런을 함께 지정합니다. 보호된
`POST /api/admin/nowloading/entries/:id/first/:kind`는 승인 증빙·기록 버전·기존 지정
ID를 확인한 뒤 지정·교체·해제하고 감사 이력을 남깁니다. 공개 제출의 배지 주장은
무시합니다. 최초 지정은 1명이며 순위나 개인 최고 기록이 바뀌어도 채널로 연결합니다.

공개 `recordSchema=3`은 최초 달성 플래그·스피드런 달성/기록·VOD 구간을 추가합니다.
기존 DB payload는 변경하지 않으며, 발행 시 승인된 스피드런만 달성 배지에 연결합니다.
기존 NEW 배지의 최초 발행 시각은 그대로 유지합니다.
