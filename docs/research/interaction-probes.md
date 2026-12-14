# 로컬 MCP 상호작용 검증

2026-12-14 · macOS arm64 · Node.js 26.14.0

저장소 루트에서 개발 의존성을 설치한 뒤 실행한다. 전체 검사는 PATH에 설치된 다음 6개 CLI를 대상으로 한다. 호스트 ID를 나열하면 해당 항목만 실행한다.

```sh
node scripts/probe-interactions.mjs
node scripts/probe-interactions.mjs codex
```

## 실제 호스트에서 확인한 결과

| 호스트 | 실행 경로 | 요청 프로토콜 | form | url | 확인 범위 |
|---|---|---|---|---|---|
| Claude Code 2.1.346 | `claude mcp list` | 2025-11-25 | 광고 | 광고 | 연결 협상 |
| Codex 0.177.4 | `codex app-server` | 2025-06-18 | 광고 | 광고 | 연결 협상, SDK 폼 3회 왕복 |
| Oh My Pi 19.6.0 | `omp render-system --tool-prompts` | 2025-11-25 | 미광고 | 미광고 | 해당 명령의 연결 협상. OMP 확장 UI는 별도 경로 |
| Grok Build 1.0.112 | `grok mcp list-tools interaction-check` | 2025-11-25 | 미광고 | 미광고 | 해당 명령의 연결 협상 |
| GitHub Copilot CLI 1.0.125 | `copilot mcp list --json` | 미관측 | 미확인 | 미확인 | 초기화 메시지 미수신 |
| Antigravity CLI 1.5.30 | `agy mcp list` | 미관측 | 미확인 | 미확인 | 초기화 메시지 미수신 |

표의 프로토콜은 호스트가 `initialize`에 기재한 버전이다. [MCP elicitation 명세](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)에 따라 빈 `elicitation: {}`도 form 지원으로 집계한다. url은 선언만 확인한다. 측정한 실행 경로와 대화형 세션의 선언은 다를 수 있다. 초기화가 관측되지 않은 호스트는 지원 여부를 판단할 수 없다.

## Codex에서 SDK 폼이 왕복한 과정

[Codex app-server](https://developers.openai.com/codex/app-server/)의 임시 스레드에서 `mcpServerStatus/list` 후 `mcpServer/tool/call`로 테스트 도구를 호출했다. 이 도구는 저장소의 [stdio 구현](../../src/manager/stdio.ts)과 [SDK 인터랙션](../../src/sdk/interactions.ts)을 직접 사용한다. 테스트 클라이언트가 같은 스레드와 서버의 `mcpServer/elicitation/request`에 순서대로 응답했다.

| SDK 호출 | 자동 응답 | 도구에서 검증한 결과 |
|---|---|---|
| `approve` | Deny 선택 | `declined` |
| `select` | Beta 선택 | `accepted`, 값 Beta |
| `confirm` | 창 닫기 시뮬레이션 | `cancelled` |

세 폼과 도구 응답까지 모두 일치하면 `roundtrip: true`가 출력된다. 폼 응답은 테스트 클라이언트가 자동으로 보냈다. Codex UI 조작은 검증 범위에 포함하지 않았다.

## Codex 단독 로컬 모델 연동 검사

`--local-model codex`를 지정하면 합성 도구 한 개와 테스트 문장만 로컬 모델에 보낸다. 표준 입력에는 `/v1`까지 포함한 공개 가능한 로컬 OpenAI 호환 기본 URL 한 줄을 제공한다. 주소는 결과에 출력하지 않는다.

```sh
node scripts/probe-interactions.mjs --local-model codex < /path/to/local-url.txt
```

이번 검사에서는 `qwen3.8-flash-next-iq3_xxs`에 한 번 추론을 요청했다. 모델이 `noop({})` 호출을 정확히 한 개 생성했다. 테스트 클라이언트가 이름과 빈 인자를 검증한 후 같은 Codex app-server 경로에서 실행해 `validatedTool: "noop"`과 `roundtrip: true`를 확인했다. 모델 호출은 테스트 클라이언트가 담당했고 Codex는 도구 실행과 폼 중계를 담당했다. Codex 자체에서 모델 턴을 시작하지 않았다.

## 격리와 범위

[검증 스크립트](../../scripts/probe-interactions.mjs)는 호스트별 임시 HOME과 작업 폴더에 테스트 서버 하나만 설정한다. 기존 설정이나 로그인 파일을 복사하지 않는다. 기본 모드는 모델을 호출하지 않는다. MCP 원문을 기록하지 않고 버전, 두 기능의 광고 여부, Codex의 왕복 성공 여부만 남긴다. 로컬 모델 모드에서는 모델과 검증한 도구 이름도 남긴다. 설치된 각 CLI 자체의 백그라운드 통신은 측정 대상에 포함하지 않았다.
