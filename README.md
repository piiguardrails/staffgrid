# StaffGrid — Agentic AI Employees & Virtual IT Company

> **Status:** Early Alpha / Fair-Code Preview — runs locally with zero API keys required.

**StaffGrid** is a local-first **agentic AI workforce** with an **MS Teams-style live meeting room** where AI employees have distinct roles, real photo portraits, offline neural voices, scoped Knowledge Base access, RBAC tools, encrypted memory, MCP integration, and human-like meeting commitments.

Instead of another terminal or developer node graph, a manager opens one URL and immediately runs a live meeting with a CEO, CFO, Systems Architect, Head of People Ops, Legal Counsel, and Principal Automation Engineer.

## Highlights
- **MS Teams-Style Live Meeting Room (`/`)**: Gallery & Speaker views, **Dark / Light / Teams** themes, framed real employee photo uploads (512×512 crop), live word-by-word Closed Captions (`CC`), floating reactions, raised hands, **active-speaker continuity** (follow-ups like `"thanks"` stay with whoever you were just talking to), and a collapsible **Chat / People / Recap** drawer.
- **ReAct Agentic Loop (`backend/agents/agent_loop.ts`)**: Multi-step Thought → Tool → Observation reasoning with live timezone context, dynamic `ask_colleague` A2A consultation, persistent commitments, and collapsible `🧠 Reasoning (N steps)` UI trace.
- **Human-Like Commitments & Scheduler**:
  - `"@Vishal, please send me a meeting note after this meeting"` → queues as `waiting_for_meeting_end` instead of firing early; executes when you click **End Meeting** (or say `"end the meeting"`).
  - `"email me the report tomorrow"` (missing time) → asks when you need it (`awaiting_clarification`) and remembers once you reply.
  - Persistent 5-second SQLite scheduler ticker for timed tasks.
- **Zero-Key Local Voice (Commercial-Safe)**:
  - **Piper TTS** (MIT engine + verified Public-Domain English voices — zero Lessac lineage, ~15× faster than Kokoro `q8` on CPU).
  - **Kokoro-82M `q4`** (Apache 2.0) optional offline voice.
  - **SHA-256 RAM + disk cache** (`data/tts_cache/`) for instant 0ms repeats.
  - Optional progressive streaming for **ElevenLabs Flash v2.5** or **OpenAI `gpt-4o-mini-tts`** if you add API keys.
- **Tools, Outbox, Reports & MCP Hub**: Local Email Outbox with **Approve & Send** human-in-the-loop cards, downloadable `.html`/`.md` executive reports, built-in mock MCP server (`mcp-builtin-ops`) + custom HTTP/webhook MCP registration, and a full `tool_audit_log`.
- **RBAC, Scoped KB & Privacy Guardrails**: Clearance tiers 1–5, per-employee tool & KB permissions matrix (**Knowledge** modal), AES-256-GCM encrypted memory with HKDF-SHA256 keys, and pluggable **PII Guardrails** (`local` regex/entropy masker or optional HTTP adapter for Enterprise PII Guardrail Studio).
- **Org Studio (`/builder`)**: Infinite 2D canvas hierarchy studio for managing reporting lines, prompts, and sandbox testing.

## Quick Start (< 60 Seconds, Zero Keys Needed)
Requires **Node.js 24+** (uses built-in `node:sqlite`).

```bash
npm install
cp .env.example .env    # Optional: add OPENROUTER_API_KEY, OPENAI_API_KEY, or ELEVENLABS_API_KEY
npm run dev             # Huddle Room: http://localhost:8090/ | Org Studio: /builder
```

### Enable Local Piper Voices (Optional, Zero API Key)
Place the MIT `rhasspy/piper` (`2023.11.14-2`) binary in `.cache/piper/piper/` and the Public-Domain `.onnx` + `.onnx.json` models in `.cache/piper/voices/` (see [ATTRIBUTION.md](./ATTRIBUTION.md)). StaffGrid auto-detects and prewarms them on boot. Without Piper or cloud keys, StaffGrid falls back seamlessly to instant 0ms Browser `SpeechSynthesis`.

## Scripts
| Command | Description |
|---|---|
| `npm run dev` | Start server with live reload (`tsx watch`) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run compiled production build |
| `npm run typecheck` | Type-check without emitting |
| `npm run verify` | Run 10-suite end-to-end test on an isolated temp SQLite DB |

## Known Alpha Limitations
- Single-user local dev default (`AUTH_ENABLED=false`) — see [SECURITY.md](./SECURITY.md) before exposing to any network.
- Built-in MCP server and email delivery use local mocks/outbox unless you configure `EMAIL_WEBHOOK_URL` / SMTP or external MCP endpoints.
- Free-tier LLM routers (e.g., `openrouter/free`) can hit `429` rate limits, triggering grounded offline KB synthesis.
- Org Studio (`/builder`) theme sync with the main Meeting Room tokens is planned.

## License & Commercial Use
StaffGrid uses a **Fair-Code / Sustainable Use** license model (draft in [LICENSE.md](./LICENSE.md)):
- **Free** for personal, hobby, research, and **internal business use**.
- **Commercial license required** to host as a SaaS, white-label, or sell access to external clients.

See [ATTRIBUTION.md](./ATTRIBUTION.md) for third-party voice/model licenses and [CONTRIBUTING.md](./CONTRIBUTING.md) before opening a PR.

Part of the **[PII Guardrails](https://github.com/piiguardrails)** ecosystem — repository: `https://github.com/piiguardrails/staffgrid`.
