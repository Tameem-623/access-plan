/** Core data model. Everything a provider produces is plain data so it can be
 * rendered as Markdown, emitted as JSON, or handed to an LLM. */

export type Status = 'have' | 'missing' | 'unknown';
export type Severity = 'blocker' | 'needed' | 'nice';

/** Where a signal was found. Never holds file contents (repos can contain secrets). */
export interface Evidence {
  repo: string;
  file: string;
  line?: number;
}

/** A fact discovered in a repo, e.g. "GCP project id acme-site". */
export interface Signal {
  provider: string;
  kind: string;
  value: string;
  evidence: Evidence;
  meta?: Record<string, string>;
}

/** Who can grant a requirement. `key` is stable (used for --owner mapping),
 * `label` is human-readable. */
export interface Owner {
  key: string;
  label: string;
  /** Extra hint, e.g. CODEOWNERS handles or the DNS host. */
  hint?: string;
}

/** Something the owner can run themselves instead of handing out broad access. */
export interface Fix {
  summary: string;
  command?: string;
  terraform?: string;
}

export interface Requirement {
  /** Stable id: provider|resource|permission */
  id: string;
  provider: string;
  resource: string;
  permission: string;
  why: string;
  severity: Severity;
  evidence: Evidence[];
  owner: Owner;
  status: Status;
  /** Result of the read-only check, or why it could not run. */
  detail?: string;
  fix?: Fix;
  /** Machine-readable data for checks (project id, repo slug, permissions to test...). */
  data?: Record<string, unknown>;
}

export interface RepoFile {
  path: string;
  content: string;
}

export interface Repo {
  /** Display name (owner/repo when known, else folder name). */
  name: string;
  root: string;
  /** owner/repo from the git remote, if it is a GitHub repo. */
  slug?: string;
  defaultBranch?: string;
  files: RepoFile[];
}

export type Action = 'migrate' | 'deploy' | 'create' | 'dns' | 'secrets' | 'database' | 'ci' | 'read';

export interface TaskIntent {
  raw: string;
  actions: Action[];
  /** Cloud regions named in the task (gcp or aws style). */
  regions: string[];
  /** Environments named in the task: staging, production, dev... */
  envs: string[];
  /** Org names / domains named in the task. */
  orgs: string[];
  /** Systems named in the task (gcp, aws, vercel, ...). */
  systems: string[];
  /** "new project(s)" / "new account" wording. */
  newInfra: boolean;
  /** Manual override of GCP project roles (e.g. from the Claude Code skill): id -> role. */
  projectRoles?: Record<string, 'target' | 'source' | 'related' | 'ignore'>;
}

export interface Identity {
  github?: string;
  gcp?: string;
  aws?: string;
}

export interface Exec {
  (cmd: string, args: string[], opts?: { timeoutMs?: number; env?: Record<string, string> }): Promise<ExecResult>;
}

export interface ExecResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  /** true when the binary is not installed */
  missing?: boolean;
}

export interface PlanContext {
  task: TaskIntent;
  repos: Repo[];
  signals: Signal[];
}

export interface CheckContext extends PlanContext {
  exec: Exec;
  identity: Identity;
  options: {
    gcloudAccount?: string;
    awsProfile?: string;
  };
  log: (msg: string) => void;
}

/** A pluggable system. Add one by creating src/providers/<name>.ts and
 * registering it in src/providers/index.ts. */
export interface Provider {
  id: string;
  title: string;
  /** Pure: read repo files and return signals. Must not run commands. */
  scan(repo: Repo): Signal[];
  /** Pure: turn signals + task intent into requirements (status 'unknown'). */
  plan(ctx: PlanContext): Requirement[];
  /** Optional, read-only: who am I in this system? */
  whoami?(ctx: Omit<CheckContext, 'identity'>): Promise<string | undefined>;
  /** Optional, read-only: set status/detail on this provider's requirements. Never mutates remote state. */
  check?(reqs: Requirement[], ctx: CheckContext): Promise<void>;
}
