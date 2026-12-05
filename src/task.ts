import type { Action, TaskIntent } from './types.ts';

/** Heuristic task parser. No LLM: keyword rules that are easy to read and extend.
 * The Claude Code skill can pass a refined intent with --intent instead. */
const ACTIONS: [Action, RegExp][] = [
  ['migrate', /\b(migrat\w*|move|moving|copy|port|cut ?over|transfer|relocat\w*)\b/i],
  ['deploy', /\b(deploy\w*|release|ship|roll ?out|publish)\b/i],
  ['create', /\b(set ?up|create|new|bootstrap|provision|stand up|spin up|greenfield)\b/i],
  ['dns', /\b(dns|domain|cut ?over|custom domain|certificate|ssl)\b/i],
  ['secrets', /\b(secrets?|credentials?|api keys?|env vars?)\b/i],
  ['database', /\b(database|db|postgres|mysql|cloud sql|data|dump|backup)\b/i],
  ['ci', /\b(ci|cd|pipeline|workflow|github actions|actions)\b/i],
  ['read', /\b(audit|review|inspect|investigate|look at)\b/i],
];

const SYSTEMS: [string, RegExp][] = [
  ['gcp', /\b(gcp|google cloud|gcloud|cloud run|firebase|bigquery|gke)\b/i],
  ['aws', /\b(aws|amazon web services|lambda|ecs|eks|s3|cloudfront|cdk)\b/i],
  ['github', /\b(github|repo|repository|pull request|pr)\b/i],
  ['vercel', /\bvercel\b/i],
  ['supabase', /\bsupabase\b/i],
  ['cloudflare', /\bcloudflare\b/i],
  ['firebase', /\bfirebase\b/i],
];

// GCP: me-central2, europe-west3, us-central1. AWS: us-east-1, me-south-1.
const REGION_RE = /\b((?:us|europe|asia|me|africa|northamerica|southamerica|australia)-[a-z]+\d)\b|\b((?:us|eu|ap|me|sa|ca|af|il|mx)-(?:north|south|east|west|central|northeast|southeast|northwest|southwest)-\d)\b/gi;

export function parseTask(raw: string): TaskIntent {
  const text = raw.trim();
  const actions = ACTIONS.filter(([, re]) => re.test(text)).map(([a]) => a);
  // A migration implies moving secrets and data, and usually DNS at cutover.
  if (actions.includes('migrate')) for (const a of ['secrets', 'database'] as Action[]) if (!actions.includes(a)) actions.push(a);
  const regions = [...new Set([...text.matchAll(REGION_RE)].map((m) => (m[1] ?? m[2]).toLowerCase()))];
  const envs: string[] = [];
  if (/\bstag(e|ing)\b|\bstg\b/i.test(text)) envs.push('staging');
  if (/\bprod(uction)?\b|\blive\b/i.test(text)) envs.push('production');
  if (/\bdev(elopment)?\b/i.test(text)) envs.push('dev');
  const orgs = [
    ...new Set(
      [...text.matchAll(/\b(?:org(?:anization)?|organisation|account|tenant)\s+([\w][\w.-]*[\w])/gi)]
        .map((m) => m[1])
        .filter((o) => !/^(the|a|an|to|for|in)$/i.test(o)),
    ),
  ];
  const systems = SYSTEMS.filter(([, re]) => re.test(text)).map(([s]) => s);
  const newInfra = /\bnew\s+(?:[\w-]+\s+){0,3}(projects?|accounts?|subscriptions?|org|environments?|clusters?|regions?)\b/i.test(text);
  return { raw: text, actions, regions, envs, orgs, systems, newInfra };
}

/** Is a file/env relevant to the task? Unknown env counts as relevant. */
export function envRelevant(task: TaskIntent, env: string | undefined): boolean {
  if (!env || task.envs.length === 0) return true;
  return task.envs.includes(env);
}
