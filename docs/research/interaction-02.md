# 주요 호스트 대화창 조사 2 · 10개

2026-12-14 · [주요 호스트 목록](../../site/src/featured-hosts.ts)

공통 MCP 경로는 현재 세션의 `initialize`에서 폼 기능이 협상된 경우에만 사용한다. 승인·확인은 부정 응답을 먼저 두고, 선택은 공개된 고정 목록으로 제한한다. [MCP 폼 명세](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)에 따라 비밀값은 폼으로 요청하지 않는다. 마스킹 열은 호스트 내 확장이 이용할 수 있는 전용 입력 경로다.

| 호스트 ID | MCP 폼 | 호스트 안의 승인·선택·확인 근거 | 비밀 입력 마스킹 |
|---|---|---|---|
| `antigravity-cli` | 미확인 | [CLI의 Ask 정책](https://antigravity.google/docs/cli/mcp/)은 MCP 실행 전 허가를 받는다. 임의의 선택·확인 창은 미확인 | 미확인 |
| `antigravity` | 미확인 | [IDE MCP 권한](https://antigravity.google/docs/ide/mcp)은 도구별·서버별 허가를 제어한다. 범용 질문 API는 미확인 | 미확인 |
| `zed` | [공식 문서](https://zed.dev/docs/ai/mcp)에서 기능 확장 대상으로 언급한다. 구현 미확인 | 네이티브 에이전트의 `agent.tool_permissions.default`에서 실행 승인을 설정한다. 사용자 지정 선택·확인은 미확인 | 미확인 |
| `pi` | 이 프로젝트의 어댑터는 네이티브 MCP 등록을 제공하지 않는다 | [Pi TUI 확장](https://docs.pi.dev/latest/tui)에서 `ctx.ui.select`, `confirm`, `custom`을 제공한다. 확장 로드 필요 | 전용 `ctx.ui.custom` 입력창 구현. 실제 모델 요청에서 입력 마스킹과 취소 확인 |
| `jetbrains-copilot` | [GitHub Copilot의 JetBrains 안내](https://docs.github.com/en/copilot/how-tos/copilot-in-your-ide/customize-copilot/extend-copilot-with-tools-and-context/extend-copilot-chat-with-mcp?tool=jetbrains)에 MCP 등록 안내가 있다. 폼은 미확인 | IDE 자체 [대화창 API](https://plugins.jetbrains.com/docs/intellij/dialog-wrapper.html)는 별도의 IDE 플러그인이 필요하다. Copilot MCP만으로 사용자 지정 창이 열린다는 근거는 미확인 | Copilot 경로 미확인 |
| `qwen-code` | [Harness 폼 처리기](https://github.com/QwenLM/qwen-code/blob/main/packages/harness/core/src/mcp/elicitation.ts)와 [CLI 브리지](https://github.com/QwenLM/qwen-code/blob/main/packages/harness/cli/src/thread-manager/thread-session/host/elicitationBridge.ts) 확인. 활성 호스트 브리지 필요 | 폼이 협상되면 선택형 질문을 보낸다. [PermissionRequest 훅](https://github.com/QwenLM/qwen-code/blob/main/docs/users/features/hooks.md)은 실행 권한 결정용이다 | 미확인 |
| `kiro` | [Kiro 폼](https://kiro.dev/docs/mcp/usage/)의 인라인 선택 지원. CLI는 2.34 이상 로컬 V3 세션 조건 | 실행 타임라인에서 선택지를 받는다. 승인·확인은 명시적으로 표시한 두 선택지로 처리한다 | 미확인 |
| `goose` | [Goose 가이드](https://goose-docs.ai/docs/guides/mcp-elicitation/)에서 Desktop 및 CLI 폼과 5분 만료를 설명한다 | 표준 폼 경로로 공개 선택지와 승인·확인을 요청한다. 실제 배포 버전의 기능 협상을 확인한다 | 미확인 |
| `hermes` | [MCP 폼 구현](https://github.com/NousResearch/hermes-agent/blob/main/tools/mcp/elicitation.py)에서 열거형 선택과 취소·거절 매핑 확인 | [clarify](https://github.com/NousResearch/hermes-agent/blob/main/tools/clarify_tool.py) 경로는 세션 콜백에 의존한다. 화면을 표시할 수 없는 세션은 승인으로 처리하지 않는다 | 미확인 |
| `omp` | [19.6.0 폼 소스](https://github.com/can1357/oh-my-pi/blob/v19.6.0/packages/coding-agent/src/mcp/elicitation.ts)에서 폼 표시 가능한 컨텍스트에만 처리기를 제공한다 | [19.6.0 확장](https://github.com/can1357/oh-my-pi/blob/v19.6.0/docs/extensions.md)의 `ctx.ui.select`와 `confirm`으로 직접 표시할 수 있다 | TUI에서 `ctx.ui.input` 세 번째 인수에 `secret: true` 지정 |
