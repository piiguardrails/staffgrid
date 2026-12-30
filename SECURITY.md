# Security Policy

## Local-Dev Defaults (Important!)
StaffGrid ships in **alpha / local-dev mode** by default:
- `AUTH_ENABLED=false` — **do not expose port `8090` directly to the public internet** without enabling authentication, HTTPS, and proper network controls.
- `GUARDRAIL_MODE=local` — masks common PII/secrets (emails, SSNs, cards, phones, API keys, high-entropy tokens) before LLM calls.
- Set a strong random `MEMORY_MASTER_KEY` in `.env` before storing persistent sensitive memories:
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  ```

## Secrets Hygiene
- Never commit `.env`, API keys, SQLite databases (`data/*.sqlite*`), generated reports (`data/reports/`), or email drafts (`data/outbox/`).
- All of these paths are excluded in `.gitignore`.

## Reporting a Vulnerability
Please do **not** open a public issue for security vulnerabilities.
Report privately using GitHub Security Advisories:
https://github.com/piiguardrails/staffgrid/security/advisories/new
