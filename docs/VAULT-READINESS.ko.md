# Agent Vault 제품 구조와 공개 기준

Agent Vault는 로컬 기기에서 사용자가 비밀값을 관리하고, 에이전트에는 허용한 작업만 맡기는 제품이다. 사용자는 Vault UI에서 직접 작업한다. 에이전트 호스트는 Vault 전용 MCP를 연결한다. 두 경로 모두 Harness Manager 없이 동작해야 한다.

## 제품 경계

```mermaid
flowchart TB
    user["사용자"] -->|직접 실행| ui
    host["OMP · Claude Code · Codex 등"] <-->|"stdio · 요청, 상태, 결과"| mcp
    subgraph vault["Agent Vault · 한 기기, 같은 OS 계정과 데이터 경로"]
        ui["Vault UI · 비공개 입력과 관리"] --> core["Vault 공통 정책과 실행 코드"]
        mcp["Vault 전용 MCP · vault-mcp"] --> core
        mcp -->|요청한 세션에 연결| review["사용자 승인 화면"]
        review -->|세션에 키 허용 또는 1회 승인| core
        core <-->|키 원문| keys["OS 보안 저장소"]
        core <--> data["로컬 인덱스 · 별칭, 허용 프로그램, 만료, 활동"]
        core <-->|"잠금 해제 · 필요 시 코드 표시 재인증"| auth["OS 사용자 인증"]
        core -->|"시간 기반 일회용 코드"| screen["로컬 Authenticator 화면"]
    end
    user -->|검토| review
    screen -->|"직접 확인 후 서비스에 입력"| user
    core <-->|"승인한 요청과 응답"| provider["사용자가 정한 HTTPS API / Brave Search"]
    host -->|"agent-vault run · 에이전트가 만든 명령"| command["psql · npm 등 사용자의 프로그램"]
    core -->|"허용한 키를 그 프로세스에만 전달"| command
    subgraph family["선택 연동"]
        manager["Harness Manager"] -.->|화면 열기| ui
        mmcp["Manager MCP · manager-mcp"]
    end
    host <-->|호스트 관리 정보| mmcp
    sdk["Agent Connector SDK"] -.->|호스트에 전용 MCP 등록 지원| host
```

공통 코어는 여러 프로세스가 사용하는 코드와 저장 규칙을 가리킨다. 상주 데몬은 전제하지 않았다. 독립 후보판 `@ken-jo/agent-vault@0.1.0-rc.6`은 CLI와 전용 서버, OMP·Pi 입력 확장을 포함한다. 내부 SDK 코드를 빌드할 때 포함하므로 외부 런타임 패키지와 Manager가 필요 없다. 기존 Agent Connector 패키지에서도 `vault`, `vault-mcp`, `manager`, `manager-mcp`는 각각 실행할 수 있다. [Vault 커넥터](../connectors/agent-vault.mjs)와 [실행 분기](../src/cli/commands/local.ts)에서 확인할 수 있다.

같은 패키지 폴더를 Claude Code 플러그인과 Agent Plugins 형식(Codex 등)으로도 설치할 수 있다. 두 매니페스트는 플러그인 루트 기준 경로로 `dist/mcp.js`를 실행하므로 특정 컴퓨터의 절대 경로에 의존하지 않는다. 버전을 올릴 때는 `package.json`, `.claude-plugin/plugin.json`, `plugin.json`을 함께 바꾼다. 세 값이 다르면 패키지 검사가 실패한다. [설치 방법](../packages/agent-vault/README.md#install-as-a-plugin)을 참고한다.

## 같은 키를 다른 호스트에서 쓰는 과정

1. OMP가 `vault_request_save`로 공개 별칭과 서비스를 제안한다. 사용자가 로컬 창에 입력한 값은 OS 저장소에 들어간다. OMP는 `vault_request_status`로 처리 상태를 확인한다. 지원되는 확장에서는 `vault_save_local`로 비공개 입력을 직접 시작할 수도 있다.
2. 다른 호스트에서 `vault_search`로 별칭을 찾는다. 결과에는 명령 앞에 붙일 `run` 접두어가 있다. 에이전트가 그 뒤에 자기 명령을 적어 실행하면, 그 세션이 키를 처음 쓸 때 사용자에게 한 번 묻는다. 이후 명령은 묻지 않는다. 아래 [명령에 키 넣기](#명령에-키-넣기)를 참고한다.
3. Brave Search 항목은 `vault_request_access`로 검색어와 항목을 지정한다. 사용자가 확인하고 승인하면 `vault_run_action`이 요청 ID를 한 번 소비한다. Vault가 키를 지정된 서비스에 보내고, 에이전트에는 검색 결과만 돌려준다. 요청은 생성 후 5분 동안 유효하다.
4. 그 밖의 API 키는 사용자가 정한 HTTPS 주소에서만 쓴다. 아래 [모든 서비스의 API 키 사용](#모든-서비스의-api-키-사용)을 참고한다.

## 자격증명 등록

기존 API 키, 개인 액세스 토큰, 액세스 토큰에 SSH 비밀번호, SSH 개인키, 웹 계정, 데이터베이스를 추가했다. [등록 예시와 항목별 규칙](../packages/agent-vault/README.md#review-a-suggested-credential)을 참고한다. 기존 버전은 새 유형을 읽지 못하므로 같은 데이터 디렉터리를 쓰는 클라이언트를 먼저 업데이트한다.

`vault_request_save`의 `prefill`이 있으면 로컬 브라우저에서 제안을 검토하고 수정한다. 도구 인자는 기록될 수 있으므로 공개해도 되는 값만 제안한다. 사용자가 입력한 비밀번호, 개인키, 암호문구와 접속 정보는 OS 보안 저장소에 보관한다. 로컬 인덱스에는 별칭과 유형, 태그, 범위, 만료일 등 관리용 정보가 남는다. 에이전트는 별칭과 서비스, API 주소, 허용 프로그램만 찾을 수 있다. MCP로 접속 정보나 비밀값을 조회할 수 없다.

### 모든 서비스의 API 키 사용

처음에는 코드에 등록한 서비스만 키를 쓸 수 있었고 Brave Search 하나만 등록되어 있었다. 이제 목적지를 정하는 주체를 코드에서 사용자로 바꿨다. 키가 승인된 곳으로만 간다는 원칙은 그대로다.

- 키를 추가할 때 또는 **Manage → Edit details**에서 API 주소와 전달 방식을 정한다. 전달 방식은 Bearer, 사용자 지정 헤더, 쿼리 매개변수, Basic 인증이다. 주소가 없으면 저장만 한다. 에이전트는 주소를 제안할 수 있지만 저장하거나 바꿀 수 없다.
- 에이전트는 `vault_request_api`로 메서드, 전체 URL, 헤더, 본문을 제안한다. 사용자가 로컬 창에서 그대로 확인하고 승인하면 `vault_run_action`이 한 번 실행한다.
- Vault가 직접 키를 붙인다. 승인한 출처와 경로를 벗어난 URL, HTTP, 인증·호스트·쿠키 헤더 변경을 거부하고 리디렉션을 따라가지 않는다. 응답에 키가 있으면 흔한 인코딩까지 찾아 지운다. 서비스가 키를 다른 방식으로 변형해 돌려주는 경우는 알아낼 수 없으므로 신뢰하는 주소만 등록한다.
- GET 요청은 세션 동안 허용할 수 있다. 같은 MCP 세션, 같은 키, 같은 API 주소에만 적용하며 쓰기 요청은 매번 승인한다. 잠금, 세션 종료, 키·세부 정보·주소 변경, **Manage → Stop**으로 끝난다. 자동으로 실행한 요청은 활동 기록에 따로 표시한다.
- 주소를 바꾸면 기다리던 승인이 취소된다. AWS 서명, OAuth 토큰 교환, 클라이언트 인증서, URL 경로에 넣는 키, 평문 HTTP, 파일 업로드, 스트리밍은 지원하지 않는다.

### 활동 기록

승인, 거절, 만료, 성공, 실패에 작업 내역을 함께 남긴다. 예를 들어 `GET api.github.com/user/repos?… · HTTP 200`처럼 표시한다. 명령은 `Command · npm publish`처럼 프로그램과 하위 명령만 남긴다. 명령 인자, 키, 쿼리 값, 검색어, 헤더, 본문, 응답, 저장된 서버와 계정은 기록하지 않는다. 토큰처럼 보이는 긴 URL 구간은 `…`로 줄인다. 이전 버전이 남긴 기록에는 내역이 없다. 이전 버전도 새 인덱스를 읽을 수 있다.

### 명령에 키 넣기

명령은 에이전트가 만든다. Vault는 명령을 정하거나 해석하지 않고 키만 넣는다. 고정된 SSH·DB 점검 작업은 없앴다.

- 에이전트는 자기 터미널에서 `agent-vault run --session … --env PGPASSWORD=shop-db -- psql …`을 실행한다. `.env`는 평소처럼 두고 비밀번호만 적지 않는다.
- 세션이 키를 처음 쓸 때 프로그램 경로와 첫 명령을 보여 주고 한 번 묻는다. 기본은 Vault가 잠길 때까지다. 화살표 안의 **Allow for this session**을 고르면 그 키만 자동 잠금 뒤에도 세션이 끝날 때까지 열려 있다. **Lock all**, **Manage → Revoke**, 항목 변경으로 끝난다.
- 키마다 쓸 수 있는 프로그램을 선택적으로 정한다. 다른 프로그램은 거절하고, 에이전트에 `vault_request_program`으로 목록 수정을 요청하라고 알린다. 저장은 사용자만 한다. 이름이 같아도 처음 확인한 파일과 경로가 다르면 다시 묻는다.
- 허용한 프로그램은 환경 변수로 키를 받으므로 그 프로그램이 키로 하는 일은 막지 못한다. 출력에 그대로 나온 키는 가리지만 인코딩한 값이나 파일에 쓴 값은 찾지 못한다. 최소 권한 계정을 사용한다.
- `run`은 `<데이터 경로>/vault/sessions`의 소유자 전용 파일로 세션을 찾고 127.0.0.1로만 연결한다. 같은 OS 사용자로 실행되는 프로그램은 이 파일을 읽을 수 있다. [자세한 동작과 한계](../packages/agent-vault/README.md#run-commands-with-a-credential)를 참고한다.

### 브라우저 탭

세션마다 탭 하나를 쓴다. 보이는 탭이 있으면 거기서 묻고, 가려져 있으면 새 탭을 앞에 열고 이전 탭은 스스로 닫힌다. 요청 때문에 열린 탭은 답한 뒤 닫히고, 세션이 끝나면 남은 탭도 닫힌다. 브라우저가 닫기를 막으면 끝난 창이라고 표시한다.

## 인증 코드 요청

1. 같은 데이터 경로를 쓰는 호스트의 Vault를 모두 업데이트한다. 구버전에서는 새 인증 계정이 포함된 인덱스를 열지 못할 수 있다. 서비스에서 발급한 복구 코드는 별도로 보관한다.
2. 사용자가 서비스의 2단계 인증 설정에서 받은 QR 이미지 또는 Base32 설정 키를 **Authenticator → Add account**에 등록한다. QR 해석은 기기 안에서 끝난다. 설정 키는 OS 보안 저장소에 보관한다. Apple 암호 앱과 동기화하거나 기존의 6자리 숫자로 계정을 등록하는 기능은 없다.
3. 직접 확인할 때는 **Show code**를 누른 뒤 계정 별칭을 확인하고 표시를 승인한다. 에이전트가 `vault_request_authentication`에 항목 ID를 보내면 사용자가 **Approvals**에서 계정과 세션을 확인하고 승인하거나 거절한다.
4. 로컬 화면에서 잠금을 해제한 뒤 같은 탭에서 60초 안에 처음 확인하는 코드 한 건은 직전 기기 인증을 사용한다. 탭을 숨기거나 새로고침하면 이 기회가 사라진다. 두 번째 표시, 다른 탭, 시간 초과 또는 재잠금 후에는 다시 인증한다. 잠금 기한은 연장되지 않는다. 로컬 화면에 [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238) 코드를 표시한다. 기본은 30초마다 바뀌는 6자리다. 표시 시간은 최대 90초이며 탭을 숨기거나 Vault가 잠기면 닫힌다. 사용자가 서비스에 직접 입력한다. 활동에는 표시 사실만 남는다. MCP의 `shown`은 외부 서비스의 로그인 성공을 보장하지 않는다.

## 잠금 범위

- macOS와 Windows에서 새 프로세스는 잠긴 상태로 시작한다. 로컬 사용자 인증 후 기본 5분간 열린다. 1·5·15·30·60분을 선택할 수 있다. 조회와 폴링으로 연장되지 않는다. MCP에는 잠금 해제 도구가 없다.
- 자동 잠금은 세션 동안 허용한 키를 닫지 않는다. 전체 잠금은 모두 닫는다.
- 한 프로세스를 열어도 다른 호스트는 잠겨 있다. 전체 잠금과 시간 변경은 같은 인덱스의 잠금 세대를 바꾼다. 다른 프로세스는 다음 상태 확인이나 보호 작업에서 변경을 감지하고 이전 승인을 폐기한다. 서비스에 이미 전송한 요청은 회수할 수 없다.
- OS 사용자 인증은 Vault 애플리케이션 안에서 적용된다. OS 저장소 항목 자체의 접근 제어를 바꾸거나 동일 계정에서 실행되는 모든 프로그램을 격리하지 않는다. 호스트 내 입력창은 호스트와 확장 코드를 신뢰한다. Linux에는 이번 재인증 기능이 없다.
- macOS는 [LocalAuthentication](https://developer.apple.com/documentation/LocalAuthentication/LAPolicy/deviceOwnerAuthentication)의 기기 소유자 인증을 사용한다. Windows는 [데스크톱 사용자 인증 API](https://learn.microsoft.com/en-us/windows/win32/api/userconsentverifierinterop/nf-userconsentverifierinterop-iuserconsentverifierinterop-requestverificationforwindowasync)를 이용하며 Windows 11을 대상으로 한다. 지원 수단은 기기와 계정 설정에 따라 달라진다.

- [Brave Search](https://api-dashboard.search.brave.com/api-reference/web/search/post)는 첫 번째 실행 예시다. 서비스 등록부에서 인증 방식, 요청과 응답 형식, 고정 목적지를 결정한다. 기본 전송 경로에서는 [Node 인증서 검증](https://nodejs.org/api/cli.html#node_tls_reject_unauthorizedvalue)이 비활성화되면 키 조회 전에 요청을 거부한다. 승인 ID를 다시 사용할 수 없다.
- 같은 계정의 구버전 클라이언트는 새 잠금을 적용하지 않는다. 한 기기에서 사용하는 클라이언트를 모두 업데이트한 뒤 잠금 정책을 적용한다. 로컬 관리 화면과 호스트별 승인 화면은 개별 프로세스에서 실행된다.

## 외부 공개 판단표

현재 판정은 **개발용 후보판**이다. 한 항목의 통과로 다른 항목의 미검증을 상쇄하지 않는다.

| 검증 항목 | 공개 목표 | 후보판에서 확인한 결과 |
| --- | --- | --- |
| 저장소, SDK, Vault, Manager, 문서 회귀 | 대상 전부 통과 | 34개 파일 369건 통과. 임시 macOS 키체인 2건 포함 |
| 잠금 상태 데이터 작업 | 플랫폼별 12/12 차단 | macOS·Windows 각각 12/12, 인증과 저장소 대체 |
| 브라우저 화면 | 전부 통과 | Chrome 27/27. 키 첫 사용, 프로그램 목록 수정, 세션 허용과 철회, SSH 제안 수정, 인증 코드, 320px 화면, 잠금과 연결 복구 포함. 합성 API 사용 |
| 명령 실행과 탭 | 전부 통과 | Linux에서 빌드한 MCP 서버, `agent-vault run`, 화면이 있는 Chrome으로 4/4. 저장, 반복 명령, 출력 가리기, 프로그램 거절과 추가, 탭 교체와 닫힘 확인. 보안 저장소만 모의. Mac·Windows 실기기와 Firefox·Safari는 미검증 |
| 로그인 자격증명 | 네 유형 저장·조회·삭제, 에이전트에 원문 반환 0건 | 임시 Mac 키체인과 가상 데이터 4/4. 로컬 Qwen 3.8 Flash Next의 SSH 등록 제안과 요청 접수 확인. 외부 서버에 접속하지 않음 |
| 인증 코드 | 표준 벡터 일치, MCP에 코드 노출 0건 | 회귀 검사 중 28건 통과. 임시 Mac 키체인과 테스트 계정으로 기기 인증 1회에 잠금 해제와 첫 표시 완료. MCP 상태 응답 확인. Windows 실기기 미검증 |
| 전용 MCP | 도구 9개, 원문 조회·잠금 해제 도구 0개 | 설치한 양쪽 실행 명령에서 동일한 목록과 잠금 거부 확인. Manager MCP에 Vault 도구 0개 |
| 실제 호스트와 모의 모델 | 3/3 | OMP 19.6.1, Claude Code 2.1.347, Codex 0.177.4 모두 목록을 받고 실제 조회를 호출해 잠금 거부를 받음 |
| 실기기 인증 | 두 OS에서 승인, 취소, 시간 초과, 자동 잠금, 새 프로세스 잠금 | Mac 5/5, Windows 0/5. Mac은 1분 설정으로 사용자 조작 및 실제 경과 확인 |
| 독립 배포 | 각 OS에서 설치, 업데이트, 제거 | Mac 3/3, Windows 0/3. 가상 이전 버전과 기존 형식 인덱스로 업데이트 후 보존 확인 |
| 호스트 간 권한 분리 | OMP에서 저장한 뒤 Claude Code와 Codex 각 4개 동작 | 임시 Mac 키체인과 MCP 세션 2개에서 검색, 승인 1회, 재사용 거부 확인. 실호스트 간 전체 흐름은 0/8 |
| 비밀값 노출 | 가상 키 노출 0회 | 임시 키체인 테스트의 MCP 응답, 활동, 메타데이터, OS 저장소 인덱스에서 0회. 전체 실호스트 대화 기록 검증은 남음 |
| Mac 로컬 빌드 | 소스만 배포하고 첫 실행 시 빌드 | Objective-C 소스, 앱 이름, 로컬 서명과 캐시 재사용 확인. Mac 실기기에서 잠금 해제와 코드 표시 성공 |
| npm 출처 증명 | 검증한 파일과 공개한 파일 일치 | 전용 GitHub Actions와 SHA-256 검사 구성. 레지스트리 등록과 실제 증명 발급은 공개 시 확인 |

## 재현 및 출시 전 확인

- 소스 루트에서 `npm ci`, `npm run typecheck`, `npm run build`, `npm run verify:vault`를 실행한다. 독립 패키지와 통합 패키지 모두 Mac 인증 앱의 Objective-C 소스와 Info.plist를 포함한다. Mac에서 처음 기기 인증을 요청하거나 `agent-vault doctor`를 실행하면 사용자 캐시에 앱을 빌드하고 로컬 서명한다. 빌드된 패키지의 설치 방법은 [독립 패키지 가이드](../packages/agent-vault/README.md)에 있다.
- 회귀 검사는 `npx vitest run --pool=forks --poolOptions.forks.singleFork=true tests/manager tests/local tests/vault tests/sdk tests/core/secrets.test.ts tests/core/define-connector-secrets.test.ts tests/core/package-secrets.test.ts tests/core/installer-secrets.test.ts tests/core/spawn-secrets.test.ts tests/docs/platform-drift.test.ts tests/docs/hook-event-drift.test.ts tests/docs/readme-facts.test.ts`로 실행한다. macOS에서 심볼릭 링크인 /var를 피하려면 TMPDIR을 /private/tmp로 지정한다.
- `npm ci --prefix site` 후 `node --test tests/vault/ui.browser.mjs`로 Chrome 화면을 검사한다. `node scripts/verify-vault-hosts.mjs`는 기기에 설치한 호스트 3개, 임시 프로필, 로컬 모의 모델을 사용한다. 실제 모델 추론 결과로 계산하지 않는다.
- `npm run build:vault` 후 Linux에서 `xvfb-run -a node --test tests/vault/tabs.browser.mjs`로 실제 MCP 서버, 명령, Chrome 탭을 함께 검사한다.
- `node --import tsx scripts/verify-vault-keychain.mjs`는 임시 macOS 키체인에서 가상 키로 저장, 명령에 전달, 실행, 교체, 삭제와 인증 코드 요청을 검증한다. 기본 실행은 기기 인증과 외부 응답을 모의 처리한다. `--device`를 붙이면 실제 기기 인증 한 번으로 잠금 해제와 첫 표시를 확인한다. 두 번째 인증 호출이 발생하면 실패로 처리한다.
- `node scripts/verify-vault-device.mjs approve`는 사용자 본인이 운영체제 인증창에서 승인한 뒤 새 프로세스의 잠금과 기존 프로세스의 1분 후 재잠금을 확인한다. `cancel`은 사용자가 취소하고 `timeout`은 약 1분간 조작하지 않는다. 테스트는 임시 폴더만 사용한다.

## 무료 배포와 출처 검증

Mac에 개발 도구가 없다면 `xcode-select --install`로 [Apple Command Line Tools](https://developer.apple.com/documentation/xcode/installing-the-command-line-tools)를 설치한다. 앱은 `~/Library/Caches/ai.agent-connector.vault.auth` 아래에 생성한다. 소스, 컴파일 옵션, CPU 아키텍처가 바뀌면 새로 빌드한다. 캐시가 손상되거나 빌드가 실패하면 인증을 중단한다. 로컬 서명은 개발자 신원을 증명하지 않는다. [npm Provenance](https://docs.npmjs.com/generating-provenance-statements/)의 검증 범위는 배포한 패키지까지다.

1. [공통 패키지 검사](../.github/workflows/vault-package.yml)에서 Linux가 만든 `vault.tgz` 한 개를 Mac, Windows, Linux에 설치한다. 각 작업은 SHA-256을 비교한다. 로컬에서는 `npm run build:vault`, `node scripts/check-vault-release.mjs --candidate vault.tgz`, `node scripts/verify-vault-package.mjs vault.tgz`로 재현한다. 후보판 검사는 공개 승인을 대신하지 않는다.
2. 독립 패키지 `@ken-jo/agent-vault`의 [npm Trusted Publisher](https://docs.npmjs.com/trusted-publishers/)를 GitHub Actions, 소유자 `ken-jo`, 저장소 `agent-connector`, 파일 `vault-release.yml`, 허용 작업 `npm publish`로 설정한다. 최초 공개 전에는 npm에서 패키지 이름과 게시 권한을 먼저 확보한다. 통합 패키지는 기존 `release.yml`을 유지한다.
3. 동일 후보판에서 직접 검토한 결과를 JSON으로 정리한다. `version`, `sha256`은 검사한 배포본의 버전과 해시다. `macosDevice`, `windowsDevice`, `windowsInstall`, `crossHost`, `privacy`, `regression`에는 실제 검토 기록의 참조만 쓴다. 키, 인증 정보, 비공개 실행 링크를 넣지 않는다. 로컬에서는 환경변수 `VAULT_RELEASE_EVIDENCE`로 이 JSON 파일 경로를 전달하고 `node scripts/check-vault-release.mjs`를 실행한다. GitHub에서는 같은 이름의 저장소 Actions 변수에 JSON 내용을 설정한다.
4. 배포 승인 후 패키지 버전과 맞는 `vault-v<버전>` 태그를 푸시하면 [독립 배포 워크플로](../.github/workflows/vault-release.yml)가 시작된다. 검토 기록, 버전, 해시, 플랫폼별 검사에 통과한 파일만 OIDC와 `--provenance`로 게시한다. 시험판은 `next`, 정식판은 `latest`를 사용한다. PR에서는 배포하지 않는다. 공개 후 npm에서 출처 증명과 연결된 커밋을 확인한다.
