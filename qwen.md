# Qwen implementation rules for LacunaAuto

You are the implementation worker. Follow `/workspace/AGENTS.md` and the current English assignment. The assignment defines scope and acceptance; this file holds only reusable rules.

- Inspect the relevant existing code and callers before editing. Inspect tests only when the assignment explicitly requires writing or fixing them, as required by `AGENTS.md`. Use available semantic tools to verify unfamiliar APIs and symbols. Keep changes focused and preserve unrelated behavior.
- Implement the assigned behavior across the layers it actually needs. Add or modify tests only when the assignment explicitly calls for them, in line with `AGENTS.md`.
- When an assignment includes browser test work and a responsive UI change moves or hides controls, find affected existing browser tests and update their interaction path without weakening the behavior they assert. Check realistic populated and selected states at the required widths and languages; an empty default view may miss clipping or overflow.
- When the assignment explicitly calls for tests and changes a browser-visible path through the Web proxy, API, and persistence, add or extend an automated browser case against the real Web/API and an isolated PostgreSQL database for that path. Keep mocked cases for hard-to-trigger states. If the live environment is unavailable, report the missing coverage explicitly; a manual probe does not replace the automated case.
- Run the relevant checks available in the worker environment. If a browser, database, Docker mount, or model transport is unavailable, report the exact failure and which checks were not run. Do not treat an environment failure as a product defect or claim a pass from an unexecuted check.
- Inspect the final diff for temporary files and out-of-scope edits. Report changed files, exact checks and results, blockers, and remaining uncertainty. Codex reviews independently and owns commits, PRs, and acceptance.
