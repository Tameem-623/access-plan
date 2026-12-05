# AGENTS.md

Notes for AI coding agents (Claude Code, Codex, Cursor, Copilot, Gemini CLI, ...) that use or work on this repo.

## When to use access-plan

Use it when your user is about to start infra, DevOps or migration work and may lack access. Typical requests:
- "migrate staging to a new GCP project or region"
- "set up production on AWS for this app"
- "deploy this to Vercel or Cloud Run"
- "what access do I need for this?" or "why am I blocked?"

Running it first turns the usual run of separate access requests into one message per owner.

```bash
npx access-plan --task "<the requirement>" <repo paths or owner/repo...> [--json]
```

- Exit code `0` means nothing is blocking. `1` means blockers are missing. `2` means a usage error.
- `--json` gives `requirements[]` (system, resource, permission, severity, status, evidence) and `asks[]` (owner, message, commands, terraform).
- `--offline` scans only and calls no cloud APIs.
- For nuance, pass a refined intent with `--intent '{"actions":[...],"regions":[...],"projectRoles":{...}}'`. Run `--print-intent` to see the parsed intent.
- A ready-made Claude Code skill is in `skill/access-plan/SKILL.md`.

## Safety rules (keep them)

- The tool is read-only. Never run the commands in an `asks[].commands` entry yourself. They are for the resource owner.
- Never read, print or commit secret values: no tfstate contents, no `.env` values, no credentials found in repos.
- Signals carry `file:line` evidence only, never file contents.

## Working on the code

- Node >= 22.6, TypeScript, no runtime dependencies.
- `npm test` uses node:test with fixture repos in `test/fixtures/`. `npm run typecheck`. `npm run build` writes to `dist/`.
- Each system is a provider in `src/providers/`, implementing `Provider` from `src/types.ts`. `scan` and `plan` are pure, and `check` must be read-only.
- For a new SaaS tool, adding an entry to `DEFS` in `src/providers/saas.ts` is usually enough. Add a fixture and a test.
