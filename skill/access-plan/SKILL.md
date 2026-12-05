---
name: access-plan
description: Before starting infra or DevOps work for a client, find every access the task needs (GitHub, GCP, AWS, DNS, Vercel, Supabase, Cloudflare, ...), check read-only what the user already has, and draft ONE consolidated ask per owner with commands the owner can run themselves. Use when the user gets a requirement like "migrate staging to region X", "set up prod for app Y", "move to new GCP projects", or asks "what access do I need for this?".
---

# access-plan

Runs the `access-plan` CLI and uses your judgment to read the task more precisely than its keyword rules can.
The CLI is read-only: it never changes access and never reads or prints secret values. Keep it that way:
- Never run the `Commands they can run` from the report yourself. They are for the owner.
- Never open or quote tfstate files, `.env` values, or credentials you notice in repos. If a repo has plaintext credentials, tell the user to rotate them, without repeating them.

## Steps

1. **Collect inputs.** The task text (or a file), and the repos: local paths or `owner/repo`. If the user didn't name repos, use the repos in the current workspace that the task touches, and say which ones you picked.

2. **Let the CLI parse the task, then refine it.**
   ```bash
   npx access-plan --task "<task>" --print-intent
   ```
   Compare it with the task. Fix what the heuristics missed and write the result as JSON:
   - `actions`: migrate, deploy, create, dns, secrets, database, ci, read
   - `regions`, `envs` (staging/production/dev; leave empty for "all"), `orgs`, `systems`, `newInfra`
   - `projectRoles`: after a first run, correct any GCP project the report classified wrongly
     (`target` = new/destination, `source` = old one to copy from, `related`, `ignore`).
     Read the repos' READMEs/docs for "old project", "retire" and cutover notes to decide.

3. **Run it** (offline first if the user is not logged in to the CLIs):
   ```bash
   npx access-plan --task "<task>" --intent '<json>' --json -o /tmp/access-plan.json <repos...> \
     [--gcloud-account you@client.com] [--aws-profile client] [--owner 'gcp:*=Name' --owner 'github:*=Name']
   ```
   Use `--offline` to skip the checks. Exit code 1 only means blockers are missing.
   Ask the user who owns what ("who handles billing / GitHub admin / DNS?") and pass `--owner` so each person gets exactly one message.

4. **Interpret the JSON.** For each requirement with `status: missing`, or `unknown` with `severity` other than `nice`:
   - Remove false positives (for example, a project that's already migrated, or a production item when the task is staging-only) and say why.
   - Add needs the repos can't show but the task implies (OAuth clients, domain verification, vendor accounts, region gating such as europe-west1 for some GCP products). Mark them as from your reading, not detected.

5. **Deliver** to the user:
   - A short summary: blockers, what they already have, what couldn't be verified.
   - One message per owner, casual and complete, from `asks[].message` and edited for tone. Put `asks[].commands` and `asks[].terraform` under it so the owner can do it themselves.
   - What the CLI could not check, and why.

Do not send the messages yourself; the user sends them.
