# 주요 29개 호스트의 네이티브 대화창 검증

2026-12-14 · macOS · Qwen3.8 Flash Next IQ3_XXS · [대상 목록](../site/src/featured-hosts.ts)

[제품 확장 계획](PRODUCT-PLAN.ko.md)에서 5단계까지 기능을 구현했다. 현재는 2단계 Vault와 3단계 통합 관리의 호스트별 검증을 보완하고 있다. 5단계 사용량 도구를 대화창 시험에 사용했다. 이번 시험 결과가 모든 단계의 출시 기준 충족을 의미하지는 않는다.

## 관찰 기준

- **결과 확인 8개**는 로컬 모델이 도구를 선택하고 실제 호스트가 창을 표시했으며 키 입력 후 도구 결과까지 확인했다. **창 확인 1개**는 마지막 결과가 확인되지 않았다. 두 그룹을 합해 실제 호스트 화면 9개다.
- **부분 확인 5개**는 편집기나 플러그인을 별도로 시험했다. **폼 미완료 2개**는 실모델이 도구를 호출했으나 SDK 폼을 끝까지 표시하지 못했다. **환경 제약 13개**는 모델과 네이티브 앱을 연결할 수 없었거나 지원 계약을 확인하지 못했다.
- 승인·선택·확인 시험은 `manager_usage({"interactive":true})`의 기간 선택 → 상세 내역 확인 → 조회 승인 순서로 진행했다. 최종 단계에서 거절해 사용량 공개를 피했다. 계정 로그인이나 외부 서비스 승인, 실제 키 저장은 시험하지 않았다.
- 호스트의 일반 도구 실행 허용창과 SDK가 요청한 창은 별도로 판정했다. 프로토콜 변환기가 필요한 경우 로컬 모델의 도구 이름과 인자를 검사해 전달했다. 테스트 클라이언트가 호출을 대신 실행한 경우에는 실사용 통과로 집계하지 않았다.

## 실모델 도구 호출과 호스트 화면

| ID | 호스트 | 결과 | 실제로 확인한 범위 |
|---|---|---|---|
| `omp` | [Oh My Pi 19.6.0](../scripts/verify-omp-pi-ui.py) | 결과 확인 | 선택창에서 Detailed, 마스킹 입력창에서 Esc를 선택했다. 모델이 두 결과를 확인했다. |
| `pi` | [Pi 1.10.0](../scripts/verify-omp-pi-ui.py) | 결과 확인 | 임시 설치본에서 선택 결과와 직접 구현한 마스킹 입력창의 취소 결과가 모델에 전달됐다. |
| `opencode` | [OpenCode 2.5.1](../scripts/verify-opencode-ui.py) | 결과 확인 | 기본 MCP에서 Today → No → Deny. 다음 모델 요청에 거절 결과가 포함됐다. |
| `claude-code` | [Claude Code 2.1.346](../scripts/verify-claude-ui.py) | 결과 확인 | Messages 변환기를 사용했다. Today → No → Deny 후 모델 답변까지 확인했다. |
| `codex` | [Codex CLI 0.177.4](../scripts/verify-codex-ui.py) | 결과 확인 | Responses 변환기로 실제 TUI에서 Last 7 days → No → Deny. 도구 결과를 수신했다. 제목과 종료 문구는 고정했고 후속 추론은 생략했다. |
| `copilot-cli` | [GitHub Copilot CLI 1.0.125](../scripts/verify-copilot-ui.py) | 결과 확인 | 로컬 BYOK로 Today → No → Deny. 거절 결과를 확인했다. 대조 시험에서 `--no-ask-user`가 폼을 차단했다. |
| `goose` | [Goose 1.63.0](../scripts/verify-goose-ui.py) | 결과 확인 | 대화형 CLI에서 Today → No → Deny. 화면과 다음 모델 요청에 거절 결과가 표시됐다. |
| `hermes` | [Hermes Agent](../scripts/verify-hermes-ui.py) | 결과 확인 | 대화형 `--cli`에서 실모델로 2회 재현했다. Today → No → Deny 후 도구 결과를 확인했다. 별도 `--tui`는 미검증이다. |
| `grok-build` | [Grok Build 1.0.112](../scripts/verify-grok-ui.py) | 창 확인 | 목록 탐색과 달리 대화형 TUI에서 폼을 선언했다. 세 창 모두 표시됐다. 거절 키 입력 후 반환값은 미확인이다. |

## 추가 검증이 필요한 이유

| ID | 호스트 | 결과 | 제약과 다음 검증 조건 |
|---|---|---|---|
| `vscode-copilot` | VS Code Copilot | 부분 확인 | VS Code 1.149.0에서 모델이 생성한 선택 요청을 테스트 코드로 전달해 QuickPick을 취소했다. 로그인한 Copilot 대화 미검증. |
| `cline` | Cline | 부분 확인 | Cline 4.1.28이 활성화된 별도 VS Code에서 Manager와 편집기 수신기를 연결해 선택창을 취소했다. Cline이 직접 호출한 경로 미검증. |
| `kilo` | Kilo Code | 부분 확인 | VS Code용 공통 수신기를 구현했다. 이 컴퓨터에 해당 확장이 없어 Kilo 자체 실행 미검증. |
| `jetbrains-copilot` | JetBrains Copilot | 부분 확인 | 플러그인 빌드와 SDK 연결 시험 통과. IDE 설치와 Copilot 수동 MCP 등록, 실제 대화 미검증. |
| `android-studio` | Android Studio | 부분 확인 | 설치본 JBR로 플러그인을 빌드했다. SDK 수신기만 검증했다. 내장 에이전트는 원격 MCP 전송이 필요해 로컬 stdio 직접 연결 불가. |
| `qwen-code` | [Qwen Code 0.30.0](../scripts/verify-qwen-ui.py) | 폼 미완료 | 도구 실행 허용창은 떴지만 폼을 선언하지 않았다. 해당 세션은 편집기 수신기 없이 실행해 모델에 unavailable이 돌아갔다. |
| `openclaw` | [OpenClaw 2026.12.10](../scripts/verify-openclaw-ui.py) | 폼 미완료 | 로컬 모델 호출과 폼 요청은 도달했다. 헤드리스 채널이 응답한 뒤 failed가 반환됐다. 대화형 채널이 필요하다. |
| `qoder-cli` | Qoder CLI 1.1.111 | 환경 제약 | 격리 설정에서 Manager 연결과 ping만 확인했다. 모델 실행은 로그인을 요구했다. |
| `antigravity-cli` | Antigravity CLI 1.5.30 | 환경 제약 | Gemini 호환 경로와 초기 데이터 처리 동의가 필요했다. 사용자 대신 동의하지 않았다. |
| `antigravity` | Google Antigravity | 환경 제약 | 설치된 App 2.9.1에서는 IDE 확장 실행 경로를 확인하지 못했다. |
| `cursor` | Cursor | 환경 제약 | 호환 편집기에서 로컬 모델 연결과 폼 협상을 검증할 수 없었다. |
| `kiro` | Kiro | 환경 제약 | 지원 버전의 대화형 세션과 지정한 로컬 모델 경로를 확보하지 못했다. |
| `visual-studio-copilot` | Visual Studio Copilot | 환경 제약 | Windows용 Visual Studio 2026 18.11 이상에서 검증이 필요하다. |
| `windsurf` | Devin Desktop (formerly Windsurf) | 환경 제약 | 설치된 편집기 및 확장 API 호환성을 확인할 수 없었다. |
| `warp` | Warp | 환경 제약 | 지정한 모델과 외부 MCP 임의 선택창을 함께 지원하는 실행 경로 미확인. |
| `zed` | Zed | 환경 제약 | 설치본과 외부 커넥터용 폼 지원 미확인. |
| `droid` | Droid | 환경 제약 | 인증된 대화형 실행 환경과 외부 폼 지원 미확인. |
| `auggie` | Auggie CLI | 환경 제약 | 지정한 모델을 연결하는 인증된 세션과 외부 대화창 API 미확인. |
| `lm-studio` | LM Studio | 환경 제약 | 앱의 일반 도구 검토창 외에 SDK 질문을 표시하는 경로 미확인. |
| `claude-desktop` | Claude Desktop | 환경 제약 | 지정한 로컬 모델을 대화 모델로 선택하는 경로 미확인. Claude Code 시험은 별도다. |

## 실행과 근거

- [SDK 연동](INTERACTIONS.md) · [VS Code 확장](../extensions/vscode-interactions/README.md) · [JetBrains 플러그인](../extensions/jetbrains-interactions/README.md)
- [공개 자료 1](research/interaction-01.md) · [공개 자료 2](research/interaction-02.md) · [공개 자료 3](research/interaction-03.md) · [초기 연결 협상](research/interaction-probes.md)

편집기 수신기는 같은 사용자와 데이터 경로의 Manager가 공개 질문을 보낼 때만 사용한다. 한 번에 창 하나를 연결한다. 활성 세션에서 MCP 폼을 선언하면 그 경로를 우선하며 취소·거절 뒤에 다른 창을 열지 않는다. 비밀 입력과 키 사용 권한은 공개 질문으로 처리하지 않는다.
