#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { realExec } from './exec.ts';
import { buildPlan } from './plan.ts';
import { loadRepo } from './repo.ts';
import { renderJson, renderMarkdown } from './report.ts';
import { parseTask } from './task.ts';

const HELP = `access-plan: find every access a task needs, check what you have (read-only), and get one ask per owner.

Usage:
  access-plan --task "migrate staging to new GCP projects in europe-west1" ./infra-repo owner/other-repo
  access-plan --task-file task.md --repo ./a --repo ./b --json

Options:
  -t, --task <text>          Task description
  -f, --task-file <path>     Read the task from a file
  -r, --repo <path|o/r>      Repo to scan (repeatable; positional args work too). owner/repo is cloned read-only with gh.
      --json                 JSON instead of Markdown
  -o, --out <path>           Write the report to a file instead of stdout
      --offline              Scan only; run no CLI checks
      --gcloud-account <a>   gcloud account to check with
      --aws-profile <p>      AWS profile to check with
      --owner <glob=Name>    Map owner keys/labels to a person, e.g. "gcp:*=Dana" (repeatable, comma-separated globs)
      --only <ids>           Only these providers (github,gcp,aws,dns,vercel,...)
      --intent <path|json>   Override the parsed task intent (used by the Claude Code skill)
      --print-intent         Print how the task was parsed and exit
      --signals              Include raw signals in --json output
  -h, --help
`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      task: { type: 'string', short: 't' },
      'task-file': { type: 'string', short: 'f' },
      repo: { type: 'string', short: 'r', multiple: true },
      json: { type: 'boolean' },
      out: { type: 'string', short: 'o' },
      offline: { type: 'boolean' },
      'gcloud-account': { type: 'string' },
      'aws-profile': { type: 'string' },
      owner: { type: 'string', multiple: true },
      only: { type: 'string' },
      intent: { type: 'string' },
      'print-intent': { type: 'boolean' },
      signals: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    process.stdout.write(HELP);
    return;
  }
  const task = values.task ?? (values['task-file'] ? readFileSync(values['task-file'], 'utf8') : undefined);
  if (!task) {
    process.stderr.write('error: --task or --task-file is required\n\n' + HELP);
    process.exit(2);
  }
  let intent: Record<string, unknown> | undefined;
  if (values.intent) intent = JSON.parse(values.intent.trim().startsWith('{') ? values.intent : readFileSync(values.intent, 'utf8'));
  if (values['print-intent']) {
    process.stdout.write(JSON.stringify({ ...parseTask(task), ...intent }, null, 2) + '\n');
    return;
  }
  const specs = [...(values.repo ?? []), ...positionals];
  if (!specs.length) {
    process.stderr.write('error: give at least one repo (path or owner/repo)\n');
    process.exit(2);
  }
  const log = (m: string) => process.stderr.write(`· ${m}\n`);
  const repos = [];
  for (const s of specs) {
    log(`scanning ${s}`);
    repos.push(await loadRepo(s));
  }
  const plan = await buildPlan({
    task,
    intent,
    repos,
    exec: realExec,
    offline: values.offline,
    gcloudAccount: values['gcloud-account'],
    awsProfile: values['aws-profile'],
    ownerMap: values.owner,
    only: values.only?.split(',').map((s) => s.trim()),
    includeSignals: values.signals,
    log,
  });
  const text = values.json ? renderJson(plan) : renderMarkdown(plan);
  if (values.out) {
    writeFileSync(values.out, text + '\n');
    log(`wrote ${values.out}`);
  } else process.stdout.write(text + '\n');
  // Exit 1 when blockers are missing, so CI/scripts can gate on it.
  if (plan.requirements.some((r) => r.status === 'missing' && r.severity === 'blocker')) process.exitCode = 1;
}

main().catch((e) => {
  process.stderr.write(`access-plan: ${(e as Error).message}\n`);
  process.exit(2);
});
