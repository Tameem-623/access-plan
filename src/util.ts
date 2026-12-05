import type { Evidence, Repo, RepoFile, Requirement, Signal } from './types.ts';

/** Line number (1-based) of a character offset. */
export function lineAt(content: string, index: number): number {
  let n = 1;
  for (let i = 0; i < index && i < content.length; i++) if (content.charCodeAt(i) === 10) n++;
  return n;
}

/** Run a global regex over a file and yield [match, line]. */
export function* matches(file: RepoFile, re: RegExp): Generator<[RegExpExecArray, number]> {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  let m: RegExpExecArray | null;
  while ((m = g.exec(file.content)) !== null) {
    yield [m, lineAt(file.content, m.index)];
    if (m[0].length === 0) g.lastIndex++;
  }
}

export function ev(repo: Repo, file: RepoFile, line?: number): Evidence {
  return { repo: repo.name, file: file.path, line };
}

export function sig(provider: string, kind: string, value: string, evidence: Evidence, meta?: Record<string, string>): Signal {
  return { provider, kind, value, evidence, meta };
}

export const isWorkflow = (p: string) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p);
export const isTf = (p: string) => /\.tf$/.test(p);
export const isTfvars = (p: string) => /\.tfvars(\.json)?$/.test(p);
export const isShell = (p: string) => /\.(sh|bash|zsh)$/.test(p) || /(^|\/)Makefile$/.test(p);
export const isDoc = (p: string) => /\.(md|mdx|txt|rst)$/i.test(p);
export const isEnvFile = (p: string) => /(^|\/)\.env(\.[\w.-]+)?$/.test(p) || /\.env\.example$/.test(p);

/** Which environment a file belongs to, from its path (envs/staging.tfvars -> staging). */
export function envOfPath(p: string): string | undefined {
  const s = p.toLowerCase();
  if (/(^|[/._-])(prod|production)([/._-]|$)/.test(s)) return 'production';
  if (/(^|[/._-])(staging|stage|stg)([/._-]|$)/.test(s)) return 'staging';
  if (/(^|[/._-])(dev|development)([/._-]|$)/.test(s)) return 'dev';
  return undefined;
}

export function uniqBy<T>(xs: T[], key: (x: T) => string): T[] {
  const seen = new Map<string, T>();
  for (const x of xs) if (!seen.has(key(x))) seen.set(key(x), x);
  return [...seen.values()];
}

export function groupBy<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of xs) {
    const k = key(x);
    const arr = m.get(k);
    if (arr) arr.push(x);
    else m.set(k, [x]);
  }
  return m;
}

/** Evidence for every signal matching a predicate (deduped, capped). */
export function evidenceOf(signals: Signal[], pred: (s: Signal) => boolean, cap = 5): Evidence[] {
  return uniqBy(signals.filter(pred).map((s) => s.evidence), (e) => `${e.repo}:${e.file}:${e.line}`).slice(0, cap);
}

export function req(r: Omit<Requirement, 'id' | 'status'> & { status?: Requirement['status'] }): Requirement {
  return { ...r, id: `${r.provider}|${r.resource}|${r.permission}`, status: r.status ?? 'unknown' };
}

/** Merge requirements with the same id (union evidence, keep the most severe). */
export function mergeRequirements(reqs: Requirement[]): Requirement[] {
  const rank = { blocker: 0, needed: 1, nice: 2 } as const;
  const out = new Map<string, Requirement>();
  for (const r of reqs) {
    const prev = out.get(r.id);
    if (!prev) {
      out.set(r.id, { ...r, evidence: [...r.evidence] });
      continue;
    }
    prev.evidence = uniqBy([...prev.evidence, ...r.evidence], (e) => `${e.repo}:${e.file}:${e.line}`).slice(0, 8);
    if (rank[r.severity] < rank[prev.severity]) prev.severity = r.severity;
    if (!prev.why.includes(r.why)) prev.why = `${prev.why}; ${r.why}`;
  }
  return [...out.values()];
}

/** Shell-quote one argument for display in a ready-to-run command. */
export function sh(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
