/** Small, data-driven providers for common dev SaaS. Each detects itself from
 * config files and env var NAMES (never values), and asks the owner for a
 * project-scoped invite or token. Add a tool by appending to DEFS. */
import type { CheckContext, PlanContext, Provider, Repo, Requirement, Signal } from '../types.ts';
import { ev, evidenceOf, isEnvFile, isWorkflow, matches, req, sig, uniqBy } from '../util.ts';

interface SaasDef {
  id: string;
  title: string;
  /** Path regexes that prove the tool is used. */
  files?: RegExp[];
  /** Env var / secret name regex (matched as identifiers). */
  envNames?: RegExp;
  /** Content regex (e.g. dependency names) -> signal. */
  content?: RegExp;
  /** Optional capture of a project/org identifier from content. */
  projectRe?: RegExp;
  permission: string;
  ownerLabel: string;
  fix: string;
  /** Read-only CLI command that proves you're logged in. */
  whoamiCmd?: [string, string[]];
}

const DEFS: SaasDef[] = [
  {
    id: 'vercel', title: 'Vercel',
    files: [/(^|\/)vercel\.json$/, /(^|\/)\.vercel\/project\.json$/],
    envNames: /\bVERCEL_(TOKEN|ORG_ID|PROJECT_ID)\b/,
    projectRe: /"projectId"\s*:\s*"([\w-]+)"/,
    permission: 'member of the Vercel team/project (deploy + env vars)',
    ownerLabel: 'Vercel team owner', fix: 'Invite me to the Vercel team (Settings → Members), Developer role is enough',
    whoamiCmd: ['vercel', ['whoami']],
  },
  {
    id: 'supabase', title: 'Supabase',
    files: [/(^|\/)supabase\/config\.toml$/],
    envNames: /\b(SUPABASE_(URL|ANON_KEY|SERVICE_ROLE_KEY|ACCESS_TOKEN|DB_PASSWORD)|NEXT_PUBLIC_SUPABASE_URL)\b/,
    projectRe: /project_id\s*=\s*"([\w-]+)"|https:\/\/([a-z0-9]{20})\.supabase\.co/,
    permission: 'member of the Supabase org/project',
    ownerLabel: 'Supabase org owner', fix: 'Invite me to the Supabase org (Developer role), or run the migration/dump yourself',
    whoamiCmd: ['supabase', ['projects', 'list']],
  },
  {
    id: 'cloudflare', title: 'Cloudflare',
    files: [/(^|\/)wrangler\.(toml|jsonc?)$/],
    envNames: /\bCLOUDFLARE_(API_TOKEN|ACCOUNT_ID|ZONE_ID)|\bCF_API_TOKEN\b/,
    content: /provider\s+"cloudflare"|cloudflare\/wrangler-action/,
    permission: 'Cloudflare account member / scoped API token (DNS edit on the zone)',
    ownerLabel: 'Cloudflare account owner', fix: 'Create a scoped API token (Zone → DNS → Edit, only the zones needed) or invite me as Domain/DNS admin',
    whoamiCmd: ['wrangler', ['whoami']],
  },
  {
    id: 'docker', title: 'Container registry',
    content: /docker\/login-action|registry:\s*(ghcr\.io|docker\.io|[\w.-]+\.azurecr\.io|[\w.-]+\.dkr\.ecr\.[\w-]+\.amazonaws\.com)/,
    envNames: /\b(DOCKERHUB_(USERNAME|TOKEN)|DOCKER_(USERNAME|PASSWORD|TOKEN))\b/,
    projectRe: /registry:\s*['"]?([\w.-]+\.[a-z]{2,}(?:\/[\w.-]+)?)/,
    permission: 'push to the image registry',
    ownerLabel: 'Registry owner', fix: 'Add me to the registry org/namespace with push, or create a push-only token stored as a CI secret',
  },
  {
    id: 'npm', title: 'npm registry',
    files: [/(^|\/)\.npmrc$/],
    envNames: /\b(NPM_TOKEN|NODE_AUTH_TOKEN)\b/,
    content: /"publishConfig"\s*:/,
    permission: 'publish rights on the npm scope / private registry read',
    ownerLabel: 'npm org owner', fix: 'Add me to the npm org team with the needed packages, or keep publishing in CI with a granular token',
    whoamiCmd: ['npm', ['whoami']],
  },
  {
    id: 'sentry', title: 'Sentry',
    files: [/(^|\/)sentry\.properties$/, /(^|\/)\.sentryclirc$/, /sentry\.(client|server|edge)\.config\.[jt]s$/],
    envNames: /\b(SENTRY_(DSN|AUTH_TOKEN|ORG|PROJECT)|NEXT_PUBLIC_SENTRY_DSN)\b/,
    content: /"@sentry\/[\w-]+"/,
    permission: 'member of the Sentry org (see issues, create DSN for new env)',
    ownerLabel: 'Sentry org owner', fix: 'Invite me to the Sentry org as Member on the project team',
  },
  {
    id: 'posthog', title: 'PostHog',
    envNames: /\b(NEXT_PUBLIC_)?POSTHOG_(KEY|API_KEY|HOST|PROJECT_ID|PERSONAL_API_KEY)\b/,
    content: /"posthog-(js|node)"/,
    permission: 'member of the PostHog project',
    ownerLabel: 'PostHog org owner', fix: 'Invite me to the PostHog org (Member)',
  },
  {
    id: 'doppler', title: 'Doppler',
    files: [/(^|\/)doppler\.ya?ml$/],
    envNames: /\bDOPPLER_TOKEN\b/,
    permission: 'access to the Doppler project/configs',
    ownerLabel: 'Doppler workplace owner', fix: 'Invite me to the Doppler project with access to the needed configs only',
    whoamiCmd: ['doppler', ['me', '--json']],
  },
  {
    id: 'infisical', title: 'Infisical',
    files: [/(^|\/)\.infisical\.json$/],
    envNames: /\bINFISICAL_(TOKEN|CLIENT_ID|PROJECT_ID)\b/,
    projectRe: /"workspaceId"\s*:\s*"([\w-]+)"/,
    permission: 'access to the Infisical project/environments',
    ownerLabel: 'Infisical org admin', fix: 'Add me to the Infisical project with access to the needed environments',
  },
];

function makeProvider(def: SaasDef): Provider {
  const scan = (repo: Repo): Signal[] => {
    const out: Signal[] = [];
    for (const f of repo.files) {
      if (def.files?.some((re) => re.test(f.path))) {
        const pm = def.projectRe ? f.content.match(def.projectRe) : null;
        out.push(sig(def.id, 'config', f.path, ev(repo, f, 1), pm ? { project: pm[1] ?? pm[2] ?? '' } : undefined));
      }
      // Env var names: only in env files (keys), workflows, and source/config. Never capture values.
      if (def.envNames && (isEnvFile(f.path) || isWorkflow(f.path) || /\.(tf|tfvars|ya?ml|toml|json|[jt]sx?|py|go|rb)$/.test(f.path))) {
        for (const [m, line] of matches(f, def.envNames)) out.push(sig(def.id, 'env', m[0], ev(repo, f, line)));
      }
      if (def.content && /(^|\/)(package\.json|.*\.tf|.*\.ya?ml)$/.test(f.path)) {
        for (const [m, line] of matches(f, def.content)) {
          const pm = def.projectRe ? m[0].match(def.projectRe) ?? f.content.match(def.projectRe) : null;
          out.push(sig(def.id, 'usage', m[0].slice(0, 80), ev(repo, f, line), pm ? { project: pm[1] ?? pm[2] ?? '' } : undefined));
        }
      }
    }
    return out;
  };
  const plan = (ctx: PlanContext): Requirement[] => {
    const s = ctx.signals.filter((x) => x.provider === def.id);
    if (!s.length) return [];
    const named = ctx.task.systems.includes(def.id);
    const projects = uniqBy(s.filter((x) => x.meta?.project), (x) => x.meta!.project).map((x) => x.meta!.project);
    const envNames = uniqBy(s.filter((x) => x.kind === 'env'), (x) => x.value).map((x) => x.value);
    return [
      req({
        provider: def.id,
        resource: `${def.title}${projects.length ? ' ' + projects.join(', ') : ''}`,
        permission: def.permission,
        why: `${def.title} is used here (${s.filter((x) => x.kind !== 'env').map((x) => x.value).slice(0, 2).join(', ') || 'env vars'}${envNames.length ? `; env: ${envNames.slice(0, 4).join(', ')}` : ''})`,
        severity: named ? 'blocker' : 'nice',
        evidence: evidenceOf(s, () => true, 4),
        owner: { key: def.id, label: def.ownerLabel },
        data: { check: 'whoami' },
        fix: { summary: def.fix },
      }),
    ];
  };
  const whoami = def.whoamiCmd
    ? async (ctx: Omit<CheckContext, 'identity'>) => {
        const r = await ctx.exec(def.whoamiCmd![0], def.whoamiCmd![1], { timeoutMs: 15_000 });
        return r.ok ? (r.stdout.split('\n').find((l) => l.trim()) ?? 'logged in').trim().slice(0, 60) : undefined;
      }
    : undefined;
  const check = async (reqs: Requirement[], ctx: CheckContext) => {
    if (!def.whoamiCmd) {
      for (const r of reqs) r.detail = `no read-only CLI check for ${def.title}; confirm with the owner`;
      return;
    }
    const r0 = await ctx.exec(def.whoamiCmd[0], def.whoamiCmd[1], { timeoutMs: 15_000 });
    for (const r of reqs) {
      if (r0.missing) r.detail = `${def.whoamiCmd[0]} CLI not installed; can't check`;
      else if (!r0.ok) {
        r.status = 'missing';
        r.detail = `not logged in to ${def.title} (\`${def.whoamiCmd[0]} ${def.whoamiCmd[1].join(' ')}\` failed)`;
      } else r.detail = `logged in to ${def.title}; project-level access not verified`;
    }
  };
  return { id: def.id, title: def.title, scan, plan, whoami, check };
}

export const saasProviders: Provider[] = DEFS.map(makeProvider);
