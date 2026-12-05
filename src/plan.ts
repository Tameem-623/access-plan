import { offlineExec } from './exec.ts';
import { providers as allProviders } from './providers/index.ts';
import { classifyProjects, type ProjectInfo } from './providers/gcp.ts';
import { parseTask } from './task.ts';
import type { Exec, Identity, Owner, Provider, Repo, Requirement, Signal, TaskIntent } from './types.ts';
import { groupBy, mergeRequirements } from './util.ts';

export interface OwnerGroup {
  /** Who to message: the --owner mapping, or the owner label. */
  to: string;
  owners: Owner[];
  items: Requirement[];
  message: string;
  commands: string;
  terraform: string;
}

export interface Plan {
  task: TaskIntent;
  identity: Identity;
  checked: boolean;
  repos: { name: string; slug?: string; files: number }[];
  gcpProjects: ProjectInfo[];
  requirements: Requirement[];
  asks: OwnerGroup[];
  signals?: Signal[];
}

export interface PlanOptions {
  task: string;
  intent?: Partial<TaskIntent>;
  repos: Repo[];
  exec?: Exec;
  offline?: boolean;
  gcloudAccount?: string;
  awsProfile?: string;
  /** glob=Name pairs, e.g. "gcp:*=Dana" */
  ownerMap?: string[];
  providers?: Provider[];
  only?: string[];
  includeSignals?: boolean;
  log?: (msg: string) => void;
}

const SEVERITY_RANK = { blocker: 0, needed: 1, nice: 2 } as const;
const STATUS_RANK = { missing: 0, unknown: 1, have: 2 } as const;

export function sortRequirements(reqs: Requirement[]): Requirement[] {
  return [...reqs].sort(
    (a, b) =>
      STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      a.provider.localeCompare(b.provider) ||
      a.resource.localeCompare(b.resource),
  );
}

function globToRe(glob: string): RegExp {
  return new RegExp('^' + glob.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
}

export function resolveOwner(owner: Owner, ownerMap: string[] = []): string {
  for (const pair of ownerMap) {
    const i = pair.lastIndexOf('=');
    if (i < 1) continue;
    const pats = pair.slice(0, i).split(',');
    if (pats.some((p) => globToRe(p.trim()).test(owner.key) || globToRe(p.trim()).test(owner.label))) return pair.slice(i + 1).trim();
  }
  return defaultGroup(owner);
}

/** Without --owner, group fine-grained owners into the few people who usually hold them. */
export function defaultGroup(owner: Owner): string {
  const k = owner.key;
  if (k === 'gcp:billing') return 'GCP billing admin';
  if (k.startsWith('gcp:')) return 'GCP project owner (org admin)';
  const rev = k.match(/^github:([^/]+)\/[^:]+:reviewers$/);
  if (rev) return `Reviewers in ${rev[1]} (code owners / env reviewers)`;
  if (k.startsWith('aws:')) return owner.label;
  return owner.label;
}

/** Should this requirement be part of an ask? */
export function isAsk(r: Requirement): boolean {
  if (r.status === 'have') return false;
  if (r.status === 'missing') return true;
  return r.severity !== 'nice'; // unknown + important: ask to confirm
}

function askLine(r: Requirement, checked: boolean): string {
  const ask = r.fix?.summary ?? `${r.permission} on ${r.resource}`;
  const tag = checked && r.status === 'unknown' ? ' (couldn\'t verify from my side, so just confirming)' : '';
  return `${ask}${tag}`;
}

export function buildAsks(reqs: Requirement[], task: TaskIntent, ownerMap: string[] = [], checked = true): OwnerGroup[] {
  const asks = reqs.filter(isAsk);
  const groups = groupBy(asks, (r) => resolveOwner(r.owner, ownerMap));
  const out: OwnerGroup[] = [];
  for (const [to, items] of groups) {
    const sorted = sortRequirements(items);
    const owners = [...new Map(sorted.map((r) => [r.owner.key, r.owner])).values()];
    const must = sorted.filter((r) => r.severity !== 'nice');
    const nice = sorted.filter((r) => r.severity === 'nice');
    const mapped = !owners.some((o) => defaultGroup(o) === to);
    const greeting = mapped ? `Hi ${to.split(/[ (]/)[0]}!` : 'Hi!';
    const lines = [
      `${greeting} Before I start on "${task.raw}", I mapped out all the access it needs so I can ask once instead of piecemeal.`,
      '',
      ...(must.length ? ['Could you sort these out?', ...must.map((r, i) => `${i + 1}. ${askLine(r, checked)}`)] : []),
      ...(nice.length ? ['', 'Nice to have, not blocking:', ...nice.map((r) => `- ${askLine(r, checked)}`)] : []),
      '',
      sorted.some((r) => r.fix?.command)
        ? 'I put ready-to-run commands below, so you can do it yourself without giving me broad admin. Thanks!'
        : 'Thanks!',
    ];
    const commands = sorted
      .filter((r) => r.fix?.command)
      .map((r) => `# ${r.permission} — ${r.resource}\n${r.fix!.command}`)
      .join('\n\n');
    const terraform = sorted.filter((r) => r.fix?.terraform).map((r) => r.fix!.terraform!).join('\n\n');
    out.push({ to, owners, items: sorted, message: lines.join('\n'), commands, terraform });
  }
  // Groups with blockers first.
  return out.sort((a, b) => b.items.filter((r) => r.severity === 'blocker').length - a.items.filter((r) => r.severity === 'blocker').length);
}

export async function buildPlan(opts: PlanOptions): Promise<Plan> {
  const log = opts.log ?? (() => {});
  const providers = (opts.providers ?? allProviders).filter((p) => !opts.only?.length || opts.only.includes(p.id));
  const task = { ...parseTask(opts.task), ...opts.intent, raw: opts.task };
  const exec = opts.offline ? offlineExec : (opts.exec ?? offlineExec);
  const signals = opts.repos.flatMap((repo) => providers.flatMap((p) => p.scan(repo)));
  const ctxBase = { task, repos: opts.repos, signals };

  let reqs = mergeRequirements(providers.flatMap((p) => p.plan(ctxBase)));

  const identity: Identity = {};
  if (!opts.offline) {
    const checkCtx = { ...ctxBase, exec, options: { gcloudAccount: opts.gcloudAccount, awsProfile: opts.awsProfile }, log };
    const active = providers.filter((p) => reqs.some((r) => r.provider === p.id));
    await Promise.all(
      active.map(async (p) => {
        if (!p.whoami) return;
        const who = await p.whoami(checkCtx);
        if (p.id === 'github' || p.id === 'gcp' || p.id === 'aws') identity[p.id] = who;
      }),
    );
    // Providers check in parallel; each one runs its own calls sequentially.
    await Promise.all(
      active.map(async (p) => {
        if (!p.check) return;
        log(`checking ${p.title}…`);
        try {
          await p.check(reqs.filter((r) => r.provider === p.id), { ...checkCtx, identity });
        } catch (e) {
          for (const r of reqs.filter((x) => x.provider === p.id)) r.detail = `check failed: ${(e as Error).message}`;
        }
      }),
    );
  } else {
    for (const r of reqs) r.detail = r.detail ?? 'not checked (--offline)';
  }
  // Placeholders left by offline/failed checks.
  for (const r of reqs) {
    if (r.fix?.command) r.fix.command = r.fix.command.replaceAll('{ME}', identity[r.provider as keyof Identity] ?? '<you>').replaceAll('{BILLING_ACCOUNT}', '<BILLING_ACCOUNT_ID>');
    if (r.fix?.terraform) r.fix.terraform = r.fix.terraform.replaceAll('{ME}', identity[r.provider as keyof Identity] ?? '<you>');
  }
  reqs = sortRequirements(reqs);
  return {
    task,
    identity,
    checked: !opts.offline,
    repos: opts.repos.map((r) => ({ name: r.name, slug: r.slug, files: r.files.length })),
    gcpProjects: classifyProjects(ctxBase),
    requirements: reqs,
    asks: buildAsks(reqs, task, opts.ownerMap, !opts.offline),
    signals: opts.includeSignals ? signals : undefined,
  };
}
