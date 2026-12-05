# access-plan

**Find every access a task needs before you start: one ask per owner, not ten.**

[![ci](https://github.com/Tameem-623/access-plan/actions/workflows/ci.yml/badge.svg)](https://github.com/Tameem-623/access-plan/actions/workflows/ci.yml) ![license](https://img.shields.io/badge/license-MIT-blue)

An open-source, read-only CLI (and Claude Code skill) that solves the **access back-and-forth** problem when onboarding to a project. It finds the permissions a task needs across **GitHub, Google Cloud (GCP), AWS, DNS, Vercel, Supabase, Cloudflare, Sentry, PostHog, Doppler, Infisical, npm and container registries**, checks which you already have, and drafts **one access request per owner** with least-privilege `gcloud`, `aws`, `gh` and Terraform commands they can run themselves.

Good fit for contractors and agencies, new hires, platform teams writing onboarding checklists, and **AI coding agents** that need to know what they're blocked on before they start ([AGENTS.md](AGENTS.md)).

You're a contractor or a new team member. A client says *"migrate staging to the new region"*. You start, and hit access blockers one at a time:

1. no write on a repo, and forking is disabled
2. a required PR review you can't self-approve
3. no billing link on the 3 new cloud projects
4. no visibility into the 2 old projects
5. secrets only the owner can copy

Each one is another message and another wait. The access-management tools out there (Opal, ConductorOne, Lumos, Apono, P0, Entitle) are paid, and they assume someone already knows what to grant. Building blocks like Baton connectors, Terraform providers, Teleport and Infisical don't do **discovery** either.

`access-plan` does discovery:

1. **Reads the task** ("migrate … to new GCP projects in europe-west1") with simple heuristics, or with an LLM through the included Claude Code skill.
2. **Scans the repos** for signals: CI workflows, GitHub environments, Actions variables and secrets, CODEOWNERS, GCP project IDs, regions, Workload Identity, service accounts, Terraform resources, state buckets, `gcloud` and `aws` commands, AWS accounts and roles, SSM and Secrets Manager names, domains, and Vercel, Supabase, Cloudflare, Sentry, PostHog, Doppler, Infisical, npm and container registries.
3. **Checks what you already have**, read-only, through `gh`, `gcloud` (testIamPermissions, billing info) and `aws` (sts, simulate-principal-policy). It skips any CLI that isn't installed or logged in.
4. **Writes one message per owner** listing everything that's missing, with **ready-to-run commands and Terraform** so the owner can grant exactly that, or do the step themselves (link billing, copy secrets) without making you an admin.

No backend and no SaaS. Nothing is changed, and secret values are never read or printed. Terraform state files, keys and lockfiles are skipped, and only names are extracted from `.env` files.

## Install

```bash
npx access-plan --help   # no install
npm i -g access-plan     # or install globally
```

Requires Node ≥ 22.6. Optional: `gh`, `gcloud`, `aws`, `dig`, and `vercel`, `supabase`, `wrangler`, `doppler` or `npm` for the checks.

## Usage

```bash
access-plan --task "migrate staging and main site to new GCP projects in europe-west1" \
  ./infra ./site-infra acme/billing-infra \
  --gcloud-account me@client.com \
  --owner 'gcp:*,dns:*=Dana' --owner 'github:*=Sam'
```

| Option | |
|---|---|
| `-t, --task` / `-f, --task-file` | the requirement as you got it |
| `-r, --repo` or positional | local path, or `owner/repo` (shallow-cloned read-only with `gh`) |
| `--json`, `-o file` | machine-readable output / write to a file |
| `--offline` | scan only, run no checks |
| `--gcloud-account`, `--aws-profile` | which identity to check as |
| `--owner 'glob=Name'` | map owner keys (`gcp:billing`, `gcp:project:*`, `github:<org>`, `github:<org>/<repo>:reviewers`, `dns:<apex>`, `aws:account:*`, `vercel`, …) to people, so each person gets one message |
| `--only github,gcp` | limit providers |
| `--intent <json\|file>` | override the parsed task (actions, regions, envs, `projectRoles`, …) |
| `--print-intent` | show how the task was read |

Exit code: `0` = nothing blocking, `1` = blockers missing, `2` = usage error.

### Output

Markdown has these sections:

- **Summary**: counts of missing, unverifiable and already-granted items.
- **GCP projects found**: each project classified as *target*, *source* or *related*, and why.
- **Needed vs. have**: per system, each requirement with its severity (`blocker` / `needed` / `nice`) and the check result.
- **Asks, one per owner**: a casual message, the commands they can run, and the equivalent Terraform.
- **Evidence**: `file:line` for every requirement, never file contents.

`--json` gives the same data, with `requirements[]` and `asks[]`.

Example ask (from a real run, trimmed):

> Hi! Before I start on "migrate staging and main site to new GCP projects in europe-west1", I mapped out all the access it needs so I can ask once instead of piecemeal.
> 1. Link acme-api-staging to the billing account (no billing access for me needed)
> 2. Link acme-site to the billing account …
> 3. Link acme-app-staging to the billing account …
>
> I put ready-to-run commands below, so you can do it yourself without giving me broad admin. Thanks!
> ```bash
> gcloud billing projects link acme-api-staging --billing-account=XXXXXX-XXXXXX-XXXXXX
> ```

## With Claude Code

Copy `skill/access-plan/SKILL.md` to `~/.claude/skills/access-plan/SKILL.md`. Then ask *"what access do I need to migrate staging to europe-west1?"*. The model refines the task intent (actions, envs, which project is old or new), runs the CLI, removes false positives, adds needs that only the task text implies, and drafts the messages. The CLI works the same without an LLM.

## How it works

```
task text ──► parseTask (heuristics, or --intent from an LLM)
repos ──► provider.scan()  ──► signals (file:line, no values)
          provider.plan()  ──► requirements (status: unknown)
          provider.check() ──► have / missing / unknown   (read-only CLI/API calls)
          buildAsks()      ──► one message + commands per owner
```

Each system is a small provider in `src/providers/`:

| Provider | Scans | Checks |
|---|---|---|
| `github` | remote, workflows (environments, `secrets.*`, `vars.*`), CODEOWNERS, repos referenced in tfvars | repo permission and fork policy, rulesets and branch protection (required reviews, bypass), environment reviewers, variables, secret names, org membership |
| `gcp` | tfvars/defaults/workflows/`.firebaserc`/SAs/docs for project IDs, regions, Terraform resource types → roles, `gcloud` commands → roles, WIF, state buckets, secret-copy commands | project visibility, `projects.testIamPermissions` per role, billing info, billing-account link rights, bucket `testPermissions` |
| `aws` | role ARNs, account IDs, `configure-aws-credentials`, Terraform `aws_*`, CDK, SSM and Secrets Manager names | `sts get-caller-identity`, `iam simulate-principal-policy` |
| `dns` | domain-like values in tfvars, `firebase.json`, `vercel.json`, CNAME | NS lookup to name the DNS host |
| `vercel`, `supabase`, `cloudflare`, `docker`, `npm`, `sentry`, `posthog`, `doppler`, `infisical` | config files and env var names | CLI login status where a read-only command exists |

### Adding a provider

Implement `Provider` from `src/types.ts`:

```ts
export const myTool: Provider = {
  id: 'mytool', title: 'My Tool',
  scan: (repo) => [/* Signal: { kind, value, evidence: {repo,file,line} } */],
  plan: (ctx) => [/* Requirement with owner, severity, fix */],
  whoami: async (ctx) => (await ctx.exec('mytool', ['whoami'])).stdout.trim(),
  check: async (reqs, ctx) => { /* read-only calls; set r.status / r.detail */ },
};
```

Then register it in `src/providers/index.ts` and add a fixture under `test/fixtures/`. For a SaaS tool, adding an entry to `DEFS` in `src/providers/saas.ts` is usually enough.

Rules for providers:
- `scan` and `plan` are pure and never run commands.
- `check` must be read-only.
- Never put file contents or secret values in signals, details or output.

## What's heuristic

- **Task parsing** is keyword based. Use `--intent` or the skill for nuance.
- **Target or source project**: a project counts as a target if it shares a file with the task's region or receives a secret-copy command. It counts as a source if it's a `variable` default that region-tagged tfvars override, if docs call it an old or retired project, or if secrets are copied from it. Correct it with `projectRoles`.
- **Roles** are the narrowest predefined role per Terraform resource type, verified with one representative permission each. The real requirement can be smaller (CI deploys through WIF) or larger (org policies, region gating).
- **Severity** is scaled down for environments the task doesn't mention.
- **GitHub variables and secrets** can only be listed with admin. Without it, "not set" may mean "set at environment level".

## Development

```bash
npm i
npm test          # node:test, fixture repos in test/fixtures
npm run build     # tsc → dist/
node dist/cli.js --offline --task "…" test/fixtures/gcp-migration
```

## Releasing

1. Bump the version: `npm version <patch|minor|major>`, then `git push --follow-tags`.
2. Create a GitHub release for that tag (`gh release create v0.1.1 --generate-notes`).
3. `.github/workflows/release.yml` tests, builds and publishes to npm through trusted publishing (OIDC). There's no npm token, and every version gets a provenance attestation.

## FAQ

**Is there an open-source tool to work out which IAM permissions or access I need for a task?**
Yes, that's this. Point it at the repos and describe the task, and it lists what's needed, what you have, and what to ask for.

**How do I ask a client for GCP or AWS access without asking for Owner or Admin?**
Each ask includes the narrowest predefined roles, optionally time-bound (IAM conditions), plus commands the owner can run themselves, such as linking billing or copying secrets, so you never need broad access.

**Does it change anything or read my secrets?**
No. Every check is read-only, and it only ever sees secret *names*, never values.

**Can an AI agent use it?**
Yes. Run `--json` for structured output, see [AGENTS.md](AGENTS.md) and the Claude Code skill in `skill/`.

## License

MIT
