# CORTEX — The AI-Native Developer Command Center
## Final Ground Truth PRD (v3.0 — May 2026)

> **One brain. All your context. Zero switching costs.**

Cortex is an AI-native desktop command center for developers managing multiple projects. It unifies terminal sessions, AI chat, named Claude Code sessions, and real-time project intelligence into a single, persistent environment.

---

## 1. Executive Summary

Cortex is built to solve **context fragmentation**. It transforms the developer workspace from a collection of disconnected windows into a "Project Brain" that accumulates knowledge, remembers patterns, and understands cross-project dependencies.

### Core Philosophy
1. **Local-First:** All data, intelligence, and browser control stay on the user's machine.
2. **Claude-Native:** Primary reasoning is powered by the user's existing Claude Max subscription via the Claude CLI.
3. **Agentic Autonomy:** The system doesn't just chat; it investigates, plans, and verifies changes using specialized MCP tools.
4. **Transparent Reasoning:** Every AI action is visible through the Shadow Terminal.

---

## 2. System Architecture

Cortex uses a hybrid architecture to balance performance with deep integration:

- **Desktop Layer (Tauri + Rust):** Handles window management, filesystem access, and native shell integration.
- **Intelligence Sidecar (Node.js/Express):** The reasoning core. Manages the SQLite database, terminal processes (PTYs), and the AI Orchestrator.
- **UI (React + Tailwind):** A VSCode-familiar interface focused on high-density information.
- **MCP Server (Model Context Protocol):** A JSON-RPC layer (Port 4710) that allows Claude Code to "reach back" into Cortex to query the project brain, patterns, and browser state.
- **Console Bridge:** A Chrome extension + WebSocket bridge that captures real-time errors from dev environments and routes them into the AI's context.

---

## 3. Core Features (Verified Working)

### 3.1 Project Management
- **Persistent Profiles:** Every project has a unique identity, tech stack detection, and status tracking.
- **Project Brain:** A dedicated "intelligence profile" containing:
    - **Summary:** High-level purpose.
    - **Architecture:** Tech stack, folder structure, and design patterns.
    - **Conventions:** Coding style and naming rules.
    - **Known Issues:** Persistent bugs or technical debt.
    - **Decisions:** Architecture Decision Records (ADR-lite).

### 3.2 Session & Terminal Management
- **Named Claude Sessions:** Every AI interaction is a first-class entity with a name, status, and usage tracking.
- **Smart Resume:** Cortex resolves historical Claude session IDs from `~/.claude/projects/` to allow seamless `claude --resume` with full context restoration.
- **Unified Terminals:** Support for standard Shell, AI Sessions, Dev Servers, and Git terminals in a tabbed interface.

### 3.3 MemPalace: The Layered Memory Stack
Cortex uses a 3-layer memory architecture to manage the token budget:
- **L0 (Identity):** Basic project metadata (Name, Stack, Path).
- **L1 (Critical):** AAAK-compressed (Asymmetric AI-Assisted Knowledge) brain fields + verified facts.
- **L2 (Room Recall):** Domain-specific context. If a user is in `src/routes`, Cortex "detects the room" and pulls relevant API patterns and routing facts.

### 3.4 AI Orchestrator & Shadow Terminal
- **Multi-Provider Routing:** Seamless switching between `claude-cli`, AWS Bedrock (Sonnet/Opus), and NVIDIA/Kimi (Devstral 2 support).
- **Plan → Execute → Reflect:** Every AI interaction flows through an explicit planning phase (streamed to the Shadow Terminal) and a post-action reflection phase.
- **Impact Graph:** Before multi-file edits, the system computes a dependency graph to show the user exactly what might break.
- **Autonomous Tool Loops:** The AI can use MCP tools (`get_project_brain`, `search_patterns`, `recall_room`) to investigate the codebase autonomously before answering.

### 3.5 Browser Intelligence
- **Embedded Control:** A sidecar-managed Chromium instance controlled via CDP (Chrome DevTools Protocol).
- **AI-Mode Browser:** Claude can navigate, click, type, and capture screenshots to debug UI issues or verify frontend changes.
- **Segregated Tools:** Browser capabilities are exposed as discrete MCP tools (e.g., `browser.dom_query`, `browser.network_failures`).

---

## 4. Database Schema (The Ground Truth)

The system operates on a 36-table SQLite database. Key tables include:

| Category | Key Tables |
|---|---|
| **Core** | `projects`, `terminals`, `notes`, `tasks`, `workspace` |
| **Sessions** | `claude_sessions`, `session_metrics`, `session_history`, `usage_daily` |
| **Intelligence** | `project_brain`, `pattern_memory`, `debug_memory`, `file_index` |
| **MemPalace** | `knowledge_graph`, `aaak_cache`, `global_knowledge`, `room_definitions` |
| **Safety** | `execution_policies`, `file_locks`, `execution_groups` |
| **Security** | `credentials` (AES-256 encrypted), `credential_access` (Audit Log) |

---

## 5. Known Gaps & Implementation Status

### Verified Working ✅
- Multi-provider Bedrock/Kimi/Gemini-Native integration.
- AAAK Compression & Room Detection.
- Shadow Terminal & Impact Graph.
- CDP Browser Control.
- Session resume via CLI resolution.
- Credential Vault (Encrypted).
- **Task Context Injection:** AI is now aware of active objectives via the L1 memory layer.
- **Autonomous Backfill:** Session observations are synthesized into Knowledge Graph facts.
- **Unified Agent Runtime:** A provider-agnostic autonomous engine (Plan -> Execute -> Reflect) that runs Kimi, Bedrock, and Gemini directly in Cortex terminal tabs.
- **Provider Adapter Architecture:** Decoupled model-specific logic from the core orchestrator, allowing for rapid integration of new AI providers.

### Partially Implemented / Simplified ⚠️
- **Playbooks:** Basic step execution works, but lacks robust conditional branching.
- **Provider Fallbacks:** OpenRouter is defined but not implemented.
- **Task Tracker:** UI exists and persists. Integrated with AI context but lacks direct tool-based manipulation from Claude.

### Broken / Missing ❌
- **Cross-Project Pattern Extraction:** Automated extraction of patterns into the global memory is currently a manual-only trigger.
- **OpenRouter Support:** Defined in orchestrator but routing logic is missing.

---

## 6. Development Strategy (Strategic Intent)

When adding features to Cortex, adhere to the following:
1. **Tool-First:** If a feature adds information, expose it as an MCP tool so Claude can query it.
2. **Shadow-Streamed:** All background processing must emit events to the `shadowRouter`.
3. **Budget-Aware:** New context sources must be added to the `context-injector.ts` layers (L1 or L2) rather than appended to the end of the prompt.
4. **Surgical:** Changes should be made to the sidecar first (API/Intelligence), then reflected in the React stores, then the UI.

---

## 7. Immediate Roadmap

1. **Task-to-Context Bridge:** Integrate the `tasks` table into `context-injector.ts` (L1 layer) so the AI is aware of active objectives.
2. **Autonomous Backfill:** Improve the `background-worker.ts` to automatically extract `session_observations` into `knowledge_graph` facts.
3. **Full Provider Implementation:** Complete the Gemini and OpenRouter fallback logic in `AIOrchestrator`.

---

*Document generated by Gemini CLI Audit — May 11, 2026*
