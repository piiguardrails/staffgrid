# Contributing to StaffGrid

Thank you for your interest in improving StaffGrid!

## Ways to Contribute
- **Tools & MCP connectors:** add new server adapters under `backend/mcp/` or departmental tools under `backend/agents/tools/`.
- **Voice providers:** plug in new permissive/commercial-safe local or streaming engines under `backend/voice/`.
- **Guardrail providers:** implement `GuardrailProvider` in `backend/guardrails/`.
- **UI & theme polish:** align `/builder` with `frontend/public/css/tokens.css`, improve accessibility, captions, and meeting controls.
- **Tests & docs:** expand `backend/scripts/verify_agents.ts` and improve setup guides.

## Local Development Setup
```bash
npm install
cp .env.example .env
npm run dev      # http://localhost:8090/ and http://localhost:8090/builder
npm run build    # Verify TypeScript compilation
npm run verify   # Run end-to-end verification suite (uses temp SQLite DB)
```

## Good First Issues (Suggested)
- Sync Org Studio (`/builder`) theme switcher with the main Meeting Room tokens
- Add live `🛡️ PII Masked: N` indicator pill in the meeting chat
- Add a Slack / Discord / SMTP delivery adapter alongside the local outbox
- Add unit tests for `stripSpeakerPrefix`, `parseTiming`, and `tts_cache`
- Package a one-line setup script to fetch `.cache/piper/` voices automatically

## Contributor License Agreement (CLA) — Draft Notice
By submitting a Pull Request to StaffGrid, you certify that:
1. You wrote the contribution yourself (or have full legal authority from your employer to submit it).
2. The contribution contains **no secrets, API keys, customer data, or confidential employer code**.
3. You grant the StaffGrid maintainers (`PII Guardrails` / https://github.com/piiguardrails) a perpetual, worldwide, royalty-free, irrevocable license to use, modify, distribute, and **sublicense** your contribution under both the Fair-Code license (`LICENSE.md`) and any future commercial/enterprise licenses — while you retain copyright to your original contribution.

> **Employees contributing from work:** If you created a fix on company time, a company laptop, or a company-paid AI tool, obtain written approval from your employer **before** opening a PR.
