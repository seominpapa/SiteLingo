# SiteLingo

실시간 통역, PDF·이미지 공유, 연필 표시, 전사록을 지원하는 다국어 회의 앱이다. 범위와 완료 기준은 [PRD.md](PRD.md)에 있으며 소스코드는 [MIT 라이선스](LICENSE)로 제공한다.

## 클론해서 로컬 실행

Node.js 22.13 이상을 사용한다. 저장소에 접근 권한이 있는 GitHub 계정으로 아래 명령을 실행한다.

~~~bash
git clone https://github.com/seominpapa/SiteLingo.git
cd SiteLingo
npm ci
cp .env.example .env
npm run build
TRANSLATION_MODE=mock npm start
~~~

브라우저에서 `http://127.0.0.1:8787`을 연다. 모의 통역은 API 키 없이 테스트 자막과 짧은 신호음으로 전달 흐름을 확인한다. 실제 통역은 `.env`에 본인의 `OPENAI_API_KEY`를 설정하고 `npm start`로 실행한다. HTTPS 주소에서 방을 만들 사람에게는 본인이 설정한 `.env`의 `SITE_LINGO_HOST_CODE`를 전달한다.

## 세 기기에서 접속

1. 맥북에서 서버를 실행한다. 다른 터미널에서 공식 cloudflared를 설치하고 임시 터널을 시작한다.

   ~~~bash
   brew install cloudflared
   cloudflared tunnel --url http://127.0.0.1:8787
   ~~~

2. 맥북 브라우저에서 터널이 출력한 HTTPS 주소를 연다. 주최자 코드로 방을 만들고 ‘초대’를 열어 QR과 참가 코드를 확인한다.
3. 아이폰은 기본 카메라로 QR을 읽어 Safari에서 연다. 갤럭시는 모바일 데이터로 같은 HTTPS 주소를 Chrome에서 연 후 참가 코드를 넣는다. 첫 시험에서 맥북은 말할 언어와 받을 언어를 한국어로, 두 휴대폰은 영어로 둔다.
4. 각 기기의 ‘음성 테스트’에서 소리를 먼저 확인하고 ‘마이크 확인’에서 권한을 허용한다. 아이폰의 화면 잠금이나 앱 전환 후 재생이 중단되면 ‘음성 테스트’를 다시 눌러 확인한다.
5. 갤럭시에서 예시 도면 PDF를 업로드한다. 맥북에서 2페이지를 열고 ‘전체에 표시’를 누른다. 아이폰에서 ‘연필’을 켜고 선을 그린다. 맥북은 스페이스바를 누른 채 마우스로 표시할 수 있다.
6. PRD 4단계의 필수 시험을 확인한다. 호스트가 ‘모두의 회의 종료’를 누르면 방에 입장한 다른 기기도 같이 종료된다. 시험 후 터널과 서버를 각각 Ctrl+C로 닫는다.

Quick Tunnel은 재실행할 때 접속 주소가 바뀐다. 다음 시험에는 새 주소와 QR을 사용한다. 로컬 서버를 재시작하면 방과 표시를 새로 만든다.

## 자동 시험과 실제 API 시험

~~~bash
npm test
npm run build
npm run test:browser
npm run test:live
~~~

- 서버 시험은 모의 통역을 사용해 언어별 분배, 방 접근 권한, 발언권, 파일·선 동기화, 오디오 포맷을 확인한다.
- 브라우저 시험은 맥북의 Chrome과 독립 컨텍스트 세 개를 사용한다. 기본 설치 위치와 다른 경우 TEST_CHROME_PATH를 지정한다. Chrome을 사용하지 않는 환경에서는 npx playwright install chromium으로 테스트 브라우저를 준비할 수 있다.
- 실제 API 시험은 macOS의 say와 ffmpeg를 사용한다. 음성 파일을 넣으려면 npm run test:live -- <한국어 파일> <영어 파일>을 실행한다. 결과 WAV 두 개에서 D25와 40mm가 전달됐는지 듣고 확인한다. 자동 시험용 음성만 WAV로 저장한다.
- 회의 화면의 ‘최근 통역 지연’은 서버가 첫 발화를 감지했다고 청자에게 알려준 시점부터의 참고값이다. 합격 판정은 실제 발화 시작부터 청자 자막 표시·음성 재생까지 잰다.

## 2026-11-26 검증 결과

| 시험 | 상태 | 확인 내용 |
|---|---|---|
| TypeScript 검사와 웹 빌드 | 통과 | React 화면, PDF 렌더링 파일, 오디오 처리 파일 빌드 |
| 서버·오디오 자동 시험 8개 | 통과 | 세 세션의 발언권과 언어별 분배, 발언 전환과 남은 번역, PDF 권한과 파일 검증, 선 복원, 회수, PCM16 변환 |
| 독립 Chrome 3세션 · 모의 통역 | 통과 | 별도 브라우저 컨텍스트에서 QR 생성, 초대 링크·참가 코드 입장, 참가자 PDF 업로드, 2페이지 발표, 좌표 일치, 새로고침 복원, 자기 선 취소 전파 확인 |
| 독립 Chrome 3세션 · 합성 입력 | 통과 | 세 세션에서 발언권 획득·반환, 양방향 모의 자막과 번역 음성 재생 예약, 동일 목표 언어 전달, 같은 언어 원문 자막, 발언 중 표시 동기화 확인 |
| Playwright 독립 실행 | 미검증 | 루프백 서버는 열렸으나 Chrome과 Chromium Headless Shell이 실행 권한 제한으로 시작되지 않음. 위 Chrome 검증은 별도 브라우저 제어로 실행 |
| 실제 OpenAI 한국어→영어·영어→한국어 | 미검증 | OPENAI_API_KEY 미설정. 현재 실행 환경에서 api.openai.com 접속도 시간 초과 |
| HTTPS 터널·맥북·아이폰·갤럭시 | 미검증 | 임시 터널 실행 및 아이폰 Safari·갤럭시 Chrome 실기기 조작 필요 |

Chrome 시험에서 PDF 2페이지의 선을 125% 확대 화면에 그렸을 때 두 100% 화면의 정규화 좌표가 일치했다. 참가자 화면을 새로고침한 뒤 같은 좌표를 복원했고, 작성자가 취소하자 주최자 화면에서도 표시가 사라졌다. 음성은 Web Audio로 만든 합성 입력을 사용했다. 실제 사용자 발화, 휴대폰 마이크·터치, 지연 기준 판정은 실기기 시험에서 확인한다.

실기기를 준비하면 맥북 터미널에서 `npm run test:live`로 양방향 API 결과를 먼저 받고, 위 ‘세 기기에서 접속’ 순서로 확인한다. 결과를 공유할 때는 기기별 통과 여부와 실패한 동작만 남긴다.

PRD의 ‘MVP 검증 완료’는 실제 API와 세 기기의 필수 시험이 모두 통과했을 때 기록한다.

## Cloudflare 스테이징과 설치형 앱

- 접속 주소는 [SiteLingo 스테이징](https://sitelingo-staging.sjkwak300.workers.dev/)이다. 회의방은 Worker와 방별 Durable Object에서 실행하며 파일은 계정의 비공개 R2 버킷에 둔다. 맥북 로컬 서버와 터널 없이 접속한다.
- 방을 만들 때는 로컬 프로젝트의 .env.staging에 있는 SITE_LINGO_HOST_CODE를 입력한다. 손님은 같은 회의의 참가 코드로 로그인 없이 들어온다.
- 스테이징은 실제 통역 모드다. 새 환경에서는 Cloudflare 대시보드의 SiteLingo Worker 설정에서 `OPENAI_API_KEY`를 Secret으로 추가하고 `TRANSLATION_MODE=mock` 설정을 제거한다. 모드는 [상태 확인 주소](https://sitelingo-staging.sjkwak300.workers.dev/api/health)에서 확인한다.
- 브라우저 초대 링크는 일반 모바일 브라우저에서 접속한다. 설치형 앱에서는 앱을 연 다음 참가 코드를 입력한다.

| 플랫폼 | 빌드 산출물 | 다음 확인 |
|---|---|---|
| macOS Apple Silicon | native-out/SiteLingo-macOS-arm64.zip | 압축 해제 후 SiteLingo.app 실행, 회의 참가 및 마이크 검증 |
| Windows x64 | native-out/SiteLingo-Windows-x64.zip | 압축 해제 후 SiteLingo.exe 실행, 회의 참가 및 마이크 검증 |
| Android | native-out/SiteLingo-Android-debug.apk | 갤럭시에 개발용 APK 설치 후 테스트 진행 |
| iOS | native-out/SiteLingo-iOS-Simulator.zip 및 native/ios/SiteLingo.xcodeproj | 시뮬레이터용은 빌드 완료. 실제 아이폰에서 Xcode Signing & Capabilities의 Team을 선택해 개발 서명 후 실행 |

기존 React 회의 화면은 네 앱에서 같은 HTTPS 주소를 연다. PC 앱은 Electron, iOS는 Swift의 WKWebView, Android는 플랫폼 WebView를 사용한다. 모바일에서 카메라·마이크 중 마이크 권한만 요청한다.

### 본인 Cloudflare 계정에 설치

1. 계정에서 Workers와 R2를 사용할 수 있도록 설정한다. 배포용 API 토큰은 해당 계정의 Workers Scripts와 Workers R2 Storage 쓰기 권한으로 만든다.
2. 로컬 `.env.staging`에 `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, 최초 개설에 쓸 `SITE_LINGO_HOST_CODE`를 설정한다. Worker와 버킷의 기본 이름은 `sitelingo-staging`이다. 다른 이름이 필요하면 `CLOUDFLARE_WORKER_NAME`, `CLOUDFLARE_R2_BUCKET`을 설정한다.
3. `npm run build:cloud`를 실행하고, 마지막 줄의 JSON에 출력된 `directory`를 `npm run deploy:staging -- <디렉터리>`에 전달한다. 기존 Worker를 업데이트할 때는 기존 바인딩과 런타임 시크릿을 사용한다. 첫 배포 후 Cloudflare Worker에 `OPENAI_API_KEY`를 시크릿으로 추가하면 실제 통역을 쓸 수 있다.
4. 설치형 앱은 `SITE_LINGO_SERVER_URL`에 본인의 Worker HTTPS 주소를 지정하고 빌드한다. macOS·Windows는 `native/desktop/build.sh`에 Electron ZIP 경로와 `mac-arm64` 또는 `win-x64`를 전달한다. Android는 `native/android/build.sh`, iOS는 `native/ios/build.sh`를 사용한다. iPhone 실기기 설치에는 Apple 개발 서명이 필요하다.

### GitHub Actions 자동배포

[CI and staging deploy](.github/workflows/ci-cd.yml)는 PR과 `main` 푸시에서 `npm ci`, `npm test`, `npm run build:cloud`를 실행한다. 배포가 설정된 저장소의 `main` 푸시 및 수동 실행은 같은 빌드를 기존 Cloudflare Worker에 배포한다.

GitHub 저장소의 **Settings → Secrets and variables → Actions**에서 다음 값을 등록한다.

| 구분 | 이름 | 값 |
|---|---|---|
| Secret | `CLOUDFLARE_API_TOKEN` | 대상 계정의 배포 전용 토큰 |
| Variable | `CLOUDFLARE_ACCOUNT_ID` | 대상 Cloudflare 계정 ID |
| Variable | `CLOUDFLARE_WORKER_NAME` | 기본값과 다른 경우 기존 Worker 이름 |
| Variable | `SITELINGO_STAGING_URL` | 배포 후 상태를 검사할 Worker HTTPS 주소 |

새 Cloudflare 계정에는 위의 직접 배포 절차로 Worker를 한 번 개설한 뒤 자동배포를 연결한다. `OPENAI_API_KEY`와 `SITE_LINGO_HOST_CODE`는 Worker 시크릿에서 관리한다.

### 2026-11-29 진행 상태

| 확인 항목 | 결과 |
|---|---|
| Worker HTTPS와 정적 웹 화면 | 통과 |
| Cloudflare 방 생성, 참가, WebSocket 연결 | 통과. 잘못된 주최자 코드는 403 |
| Cloudflare PDF 업로드와 다운로드 | 통과. 다운로드 바이트가 원본과 일치하고 로그인 세션 없는 파일 요청은 401 |
| 앱 빌드 | Android 디버그 APK, iOS 시뮬레이터·기기용 빌드, macOS·Windows 패키지 생성 |
| 실제 OpenAI API와 네 플랫폼 교차 시험 | 미검증. Worker에 OpenAI API 키를 넣고 실제 기기에서 입장, 음성, 도면 표시 및 복구를 시험해야 함 |
| 아이폰 물리 설치 | 개발 서명과 기기 연결 필요 |

최종 교차 시험 기준은 PRD의 ‘최종 통합 검증’을 따른다. 주최자 Google 로그인과 승인 관리자 화면은 후속 범위에 둔다.

### 2026-11-30 실제 통역 재검증

OpenAI 키 등록 이후 Cloudflare에서 OpenAI로 연결할 때 오류가 발생했다. Worker의 WebSocket 업그레이드 요청이 리디렉션을 따라가지 않도록 설정하고, 인증·접근 권한·사용 한도 오류를 구분하도록 수정해 스테이징에 배포했다.

두 테스트 참가자의 실시간 회의 WebSocket에서 공개 음성 샘플을 송신했다. 한국어→영어는 `Hello, everyone.`, 영어→한국어는 `안녕하세요` 자막과 무음이 아닌 번역 음성 데이터를 받았다. 첫 자막과 첫 소리가 포함된 음성 데이터까지 한국어→영어는 1.49초와 1.87초, 영어→한국어는 1.63초와 1.77초였다. 언어별 샘플 한 건의 수신 시점이며 PRD의 실기기 지연 시간 시험은 별도다.

샘플은 Wikimedia Commons의 [여러분, 안녕하세요](https://commons.wikimedia.org/wiki/File:여러분,_안녕하세요.ogg)(masterTOPIK, CC BY 3.0)와 [How are you?](https://commons.wikimedia.org/wiki/File:En-uk-How_are_you.ogg)(Shtooka Project·Judith Franck, CC BY 3.0 US)를 사용했다. 두 샘플을 24 kHz 단일 채널 PCM으로 변환하고 끝에 무음을 덧붙였다. 실제 기기의 스피커 재생과 마이크, 도면 동시 사용은 최종 교차 검증에서 확인한다.

### 발언 버튼과 주최자 인증 저장

- `발언 시작`을 한 번 누르고, 같은 버튼의 `발언 종료`를 다시 누른다. 연결이 끊기거나 10초 동안 마이크 데이터가 들어오지 않으면 서버가 발언권을 회수한다. 회의 화면 왼쪽 하단에서 발언자 이름 또는 `발언자 없음`을 확인한다.
- 저장된 주최자 인증이 있으면 방을 만들 때 자동 적용된다. 코드 변경 시 인증은 만료된다. 회의 만들기 화면의 `저장 해제`로 적용 중인 인증을 지울 수 있다.

### 회의 전사록

회의 제목을 입력해 방을 만든 뒤 **모두의 회의 종료**를 누르면 발언자의 원문 자막을 마저 받아 저장한다. 첫 화면의 **전사록**에서는 주최자 코드로 목록과 내용을 열고 `회의제목_YYYY-MM-DD.txt`를 내려받을 수 있다. 파일명 날짜는 한국 시간 기준 종료일이다. 열린 전사록에서 **삭제**를 누르고 확인하면 해당 전사록을 영구 삭제한다. 클라우드는 R2의 `transcripts/` 경로에 저장하며, 로컬 서버에서는 `.sitelingo-data/transcripts/`에 보관한다.
- 번역 서버로 오디오를 보내는 단위를 200ms에서 100ms로 줄였다. 번역 음성 재생 시 첫 발화 앞의 무음을 건너뛰고, 발화 사이 휴지는 유지한다. 실기기에서의 체감 지연은 `최근 통역 지연`과 함께 확인한다.
