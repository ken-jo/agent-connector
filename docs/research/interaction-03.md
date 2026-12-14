# 주요 호스트 대화창 조사 3 · 9개

2026-12-14 · [주요 호스트 목록](../../site/src/featured-hosts.ts)

여기서 **폼**은 커넥터가 MCP `elicitation/create`로 사용자에게 직접 질문하는 기능이다. 호스트가 자체적으로 띄우는 도구 실행 승인이나 OAuth 로그인 창만으로는 SDK의 임의 질문을 표시할 수 있다고 판단하지 않았다. **미확인**은 조사한 문서와 코드에서 해당 계약을 확정할 수 없다는 뜻이다. 표는 공개 문서와 코드 검토 결과이며 실제 UI 조작 검증과 구분한다.

| 호스트 ID | MCP 폼 근거 | 승인·선택·확인 창을 표시할 경로 | 비밀 입력 및 제한 | 근거 |
|---|---|---|---|---|
| `openclaw` | 조건부 | Gateway의 구조화된 입력 처리기가 폼을 받아 응답한다. MCP Apps 활성화 여부와 실제 채널의 표시 기능을 확인한다. | Control UI의 보호된 비밀 입력은 OpenClaw 저장소용이다. Vault용 마스킹 경로는 미확인. | [폼 처리 코드](https://github.com/openclaw/openclaw/blob/517c737df0f23bc2e2caf1163d67b9ced13999f6/src/agents/mcp-client-elicitation.ts#L90-L148) · [릴리스](https://docs.openclaw.ai/releases/2026.12.9) · [비밀 입력](https://docs.openclaw.ai/start/why-openclaw/secrets) |
| `windsurf` | 미확인 | Devin Local 공식 문서는 MCP 도구 실행 전 승인과 훅을 설명한다. 이전 Cascade 버전의 임의 질문 표시는 별도 검증이 필요하다. | 설치된 편집기에서 마스킹 API 호환성 미확인. | [Cascade에서 연결되는 공식 설정 문서](https://docs.devin.ai/desktop/cascade/mcp) |
| `grok-build` | 대화형 TUI 실측, 목록 조회 시 미광고 | xAI TUI에 MCP 질문 카드가 있고 boolean과 단일·복수 선택 스키마를 해석한다. 권한 승인창과 질문 카드가 구분된다. | 일반 폼은 공개 입력으로 제한한다. | [TUI 문서](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/03-keyboard-shortcuts.md) · [폼 스키마](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-tools/src/mcp_elicitation/schema.rs#L55-L90) |
| `auggie` | 미확인 | 도구별 권한 정책과 실행 전후 훅은 문서화되어 있다. 훅 출력으로 임의 선택·확인 창을 여는 경로는 미확인. | 마스킹 API 미확인. | [권한](https://docs.augmentcode.com/cli/permissions) · [훅](https://docs.augmentcode.com/cli/hooks) · [MCP](https://docs.augmentcode.com/cli/integrations) |
| `qoder-cli` | 공식 문서 확인 | CLI의 `elicitation: {}` 선언은 폼을 의미한다. SDK에서는 사용자 질문을 `onElicitation`으로 받는다. 실제 렌더링은 실행 클라이언트에 좌우된다. | 문서상 URL 모드 미광고. 폼으로 비밀 입력을 받지 않는다. | [MCP 통합](https://docs.qoder.com/cli/sdk/mcp) · [사용자 입력 핸들러](https://docs.qoder.com/cli/sdk/user-input) |
| `lm-studio` | 미확인 | 도구 인자를 검토·수정하는 실행 확인창을 제공한다. 사용자가 항상 허용을 선택할 수 있어 추가 동의의 근거로 쓰지 않는다. | 별도 비밀 입력 API 미확인. | [도구 확인창](https://lmstudio.ai/blog/lmstudio-v0.3.17) · [MCP 설정](https://lmstudio.ai/docs/app/mcp) |
| `android-studio` | 미확인 | Gemini Agent의 변경 승인 기능이 있다. 문서상 MCP 연결은 HTTP 또는 SSE이며 로컬 stdio 커넥터를 직접 실행할 수 없다. | Gemini용 마스킹 경로 미확인. IDE 플러그인은 별도 개발 대상이다. | [전송 방식과 제한](https://developer.android.com/studio/gemini/add-mcp-server) · [에이전트 모드](https://developer.android.com/studio/gemini/agent-mode) |
| `visual-studio-copilot` | 공식 문서 확인 | Visual Studio 2026 18.11 릴리스 문서가 채팅 안에서 MCP 질문에 응답하는 UI를 명시한다. boolean·enum 표시 방식은 현장 검증 대상이다. | Visual Studio 전용 비밀 입력 경로 미확인. VS Code 드라이버를 재사용한다고 가정하지 않는다. | [Visual Studio 릴리스](https://learn.microsoft.com/en-us/visualstudio/releases/2026/release-notes-v18.11) · [MCP 설정](https://learn.microsoft.com/en-us/visualstudio/ide/mcp-servers) |
| `claude-desktop` | 일반 폼 미확인 | Claude Desktop의 대화형 커넥터는 자체 UI와 작업 승인 기능을 제공한다. 로컬 stdio 서버의 일반 폼과 MCP Apps 경로는 별도 검증이 필요하다. | MCPB의 민감한 설치 설정은 실행 중 Vault 입력 API와 구별한다. | [대화형 커넥터](https://support.claude.com/en/articles/13454812-use-interactive-connectors-in-claude) · [로컬 MCP](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop) · [MCPB 설정](https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md) |
