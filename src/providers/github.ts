import { firstLine } from '../exec.ts';
import { envRelevant } from '../task.ts';
import type { CheckContext, Owner, PlanContext, Provider, Repo, Requirement, Signal } from '../types.ts';
import { ev, evidenceOf, isTfvars, isWorkflow, matches, req, sh, sig, uniqBy } from '../util.ts';

const ID = 'github';
const BUILTIN_SECRETS = new Set(['GITHUB_TOKEN']);

function scan(repo: Repo): Signal[] {
  const out: Signal[] = [];
  if (repo.slug) out.push(sig(ID, 'repo', repo.slug, { repo: repo.name, file: '.git/config' }, { default_branch: repo.defaultBranch ?? '' }));
  for (const f of repo.files) {
    if (isWorkflow(f.path)) {
      for (const [m, line] of matches(f, /^\s*environment:\s*(?:\n\s+name:\s*)?['"]?([\w.\- ${}()|&']+?)['"]?\s*$/m)) {
        const name = m[1].trim();
        if (!name.includes('${{')) out.push(sig(ID, 'environment', name, ev(repo, f, line)));
      }
      for (const [m, line] of matches(f, /\bsecrets\.([A-Za-z_][A-Za-z0-9_]*)/)) {
        if (!BUILTIN_SECRETS.has(m[1])) out.push(sig(ID, 'actions-secret', m[1], ev(repo, f, line)));
      }
      for (const [m, line] of matches(f, /\bvars\.([A-Za-z_][A-Za-z0-9_]*)/)) out.push(sig(ID, 'actions-variable', m[1], ev(repo, f, line)));
      for (const [, line] of matches(f, /^\s*workflow_dispatch:/m)) out.push(sig(ID, 'workflow-dispatch', f.path, ev(repo, f, line)));
    }
    if (/(^|\/)CODEOWNERS$/.test(f.path)) {
      for (const [m, line] of matches(f, /^(?!\s*#).*$/m)) {
        for (const h of m[0].matchAll(/@([\w-]+(?:\/[\w-]+)?)/g)) out.push(sig(ID, 'codeowner', h[1], ev(repo, f, line)));
      }
    }
    // Other repos referenced from infra config (deploy targets, WIF conditions).
    if (isTfvars(f.path) || f.path.endsWith('.tf')) {
      const owner = f.content.match(/github_(?:repo(?:sitory)?_owner|org)\s*=\s*"([\w.-]+)"/)?.[1];
      if (owner) {
        for (const [m, line] of matches(f, /github_[\w]*repo\w*\s*=\s*"([\w.-]+)"/)) {
          if (/owner/.test(m[0])) continue;
          out.push(sig(ID, 'repo-ref', `${owner}/${m[1]}`, ev(repo, f, line)));
        }
      }
    }
  }
  return out;
}

const orgOwner = (org: string, hint?: string): Owner => ({ key: `github:${org}`, label: `GitHub admin of ${org}`, hint });

function plan(ctx: PlanContext): Requirement[] {
  const { task, signals, repos } = ctx;
  const s = signals.filter((x) => x.provider === ID);
  const out: Requirement[] = [];
  const changing = task.actions.some((a) => a !== 'read');

  for (const repo of repos) {
    if (!repo.slug) continue;
    const slug = repo.slug;
    const [org] = slug.split('/');
    const inRepo = (x: Signal) => x.evidence.repo === repo.name;
    const owners = uniqBy(s.filter((x) => inRepo(x) && x.kind === 'codeowner'), (x) => x.value).map((x) => '@' + x.value);
    const hint = owners.length ? `CODEOWNERS: ${owners.join(' ')}` : undefined;
    const branch = repo.defaultBranch ?? 'main';

    out.push(
      req({
        provider: ID,
        resource: `repo ${slug}`,
        permission: changing ? 'write (push branches, open PRs)' : 'read',
        why: changing ? 'the task changes code/config in this repo' : 'the task reads this repo',
        severity: changing ? 'blocker' : 'needed',
        evidence: [{ repo: repo.name, file: '.git/config' }],
        owner: orgOwner(org, hint),
        data: { slug, check: 'repo-access', need: changing ? 'push' : 'pull' },
        fix: {
          summary: `Add me as a collaborator with write on ${slug}`,
          command: `gh api -X PUT repos/${slug}/collaborators/{ME} -f permission=push`,
        },
      }),
    );

    if (changing) {
      out.push(
        req({
          provider: ID,
          resource: `repo ${slug} (${branch})`,
          permission: 'merge to default branch',
          why: `changes land on ${branch}; branch rules may require someone else's approval`,
          severity: 'needed',
          evidence: [{ repo: repo.name, file: '.git/config' }],
          owner: { key: `github:${slug}:reviewers`, label: `Reviewer on ${slug}`, hint },
          data: { slug, branch, check: 'merge-gate' },
          fix: { summary: `Approve my PRs on ${slug} when they're up`, command: `gh pr review <PR_NUMBER> --repo ${slug} --approve` },
        }),
      );
    }

    // Deployment environments with reviewers gate CI applies.
    const envs = uniqBy(s.filter((x) => inRepo(x) && x.kind === 'environment'), (x) => x.value.toLowerCase());
    for (const e of envs) {
      const envName = e.value;
      const relevant = envRelevant(task, /prod/i.test(envName) ? 'production' : /stag/i.test(envName) ? 'staging' : undefined);
      out.push(
        req({
          provider: ID,
          resource: `environment ${envName} in ${slug}`,
          permission: 'deploy (pass environment protection)',
          why: 'a workflow job deploys through this GitHub Environment',
          severity: relevant ? 'needed' : 'nice',
          evidence: evidenceOf(s, (x) => inRepo(x) && x.kind === 'environment' && x.value === envName),
          owner: { key: `github:${slug}:reviewers`, label: `Reviewer on ${slug}`, hint },
          data: { slug, env: envName, check: 'environment' },
          fix: {
            summary: `Approve the waiting "${envName}" deployment in Actions (Review deployments), or add me as a required reviewer on it`,
            command: `gh run list --repo ${slug} --status waiting   # then approve in the run's "Review deployments" dialog`,
          },
        }),
      );
    }

    // Repo/environment variables the workflows read. Setting them needs admin.
    const vars = uniqBy(s.filter((x) => inRepo(x) && x.kind === 'actions-variable'), (x) => x.value);
    if (vars.length && changing) {
      const names = vars.map((v) => v.value);
      out.push(
        req({
          provider: ID,
          resource: `Actions variables in ${slug}`,
          permission: 'set/update repository variables (admin)',
          why: `workflows read ${names.join(', ')}; a move to new infra usually changes them${names.some((n) => /READY|ENABLED?$/.test(n)) ? ', and feature gates like ' + names.filter((n) => /READY|ENABLED?$/.test(n)).join(', ') + ' must be flipped' : ''}`,
          severity: 'needed',
          evidence: evidenceOf(s, (x) => inRepo(x) && x.kind === 'actions-variable', 6),
          owner: orgOwner(org, hint),
          data: { slug, names, check: 'variables' },
          fix: {
            summary: `Set these repo variables (values from the new infra outputs), or give me admin on ${slug}`,
            command: names.map((n) => `gh variable set ${n} --repo ${slug} --body ${/READY|ENABLED?$/.test(n) ? 'true' : sh('<value>')}`).join('\n'),
          },
        }),
      );
    }

    const secrets = uniqBy(s.filter((x) => inRepo(x) && x.kind === 'actions-secret'), (x) => x.value);
    if (secrets.length) {
      const names = secrets.map((v) => v.value);
      out.push(
        req({
          provider: ID,
          resource: `Actions secrets in ${slug}`,
          permission: 'secrets exist (values set by owner)',
          why: `workflows read ${names.join(', ')}`,
          severity: 'nice',
          evidence: evidenceOf(s, (x) => inRepo(x) && x.kind === 'actions-secret', 6),
          owner: orgOwner(org, hint),
          data: { slug, names, check: 'secrets' },
          fix: {
            summary: 'Set any missing secrets yourself (values never need to pass through me)',
            command: names.map((n) => `gh secret set ${n} --repo ${slug}   # paste value at the prompt`).join('\n'),
          },
        }),
      );
    }
  }

  // Repos referenced from config but not scanned: read access helps.
  const scanned = new Set(repos.map((r) => r.slug).filter(Boolean));
  for (const ref of uniqBy(s.filter((x) => x.kind === 'repo-ref'), (x) => x.value.toLowerCase())) {
    if (scanned.has(ref.value)) continue;
    const [org] = ref.value.split('/');
    out.push(
      req({
        provider: ID,
        resource: `repo ${ref.value}`,
        permission: 'read',
        why: 'referenced from infra config (deploy target / WIF binding); needed to verify CI after the move',
        severity: 'nice',
        evidence: evidenceOf(s, (x) => x.kind === 'repo-ref' && x.value === ref.value),
        owner: orgOwner(org),
        data: { slug: ref.value, check: 'repo-access', need: 'pull' },
        fix: { summary: `Give me read on ${ref.value}`, command: `gh api -X PUT repos/${ref.value}/collaborators/{ME} -f permission=pull` },
      }),
    );
  }
  return out;
}

async function ghJson(ctx: CheckContext, path: string): Promise<{ ok: boolean; status?: number; data?: any; err?: string }> {
  const r = await ctx.exec('gh', ['api', '-H', 'Accept: application/vnd.github+json', path]);
  if (r.missing) return { ok: false, err: 'gh not installed' };
  if (!r.ok) {
    const status = Number(r.stderr.match(/HTTP (\d{3})/)?.[1] ?? r.stdout.match(/"status":\s*"(\d{3})"/)?.[1]);
    return { ok: false, status: Number.isFinite(status) ? status : undefined, err: firstLine(r.stderr || r.stdout) };
  }
  try {
    return { ok: true, data: JSON.parse(r.stdout) };
  } catch {
    return { ok: false, err: 'unparseable response' };
  }
}

async function whoami(ctx: Omit<CheckContext, 'identity'>): Promise<string | undefined> {
  const r = await ctx.exec('gh', ['api', 'user', '--jq', '.login']);
  return r.ok ? r.stdout.trim() : undefined;
}

async function check(reqs: Requirement[], ctx: CheckContext): Promise<void> {
  const me = ctx.identity.github;
  if (!me) {
    for (const r of reqs) r.detail = 'gh not installed or not logged in (run `gh auth login`)';
    return;
  }
  const repoCache = new Map<string, Awaited<ReturnType<typeof ghJson>>>();
  const repoInfo = async (slug: string) => {
    if (!repoCache.has(slug)) repoCache.set(slug, await ghJson(ctx, `repos/${slug}`));
    return repoCache.get(slug)!;
  };

  for (const r of reqs) {
    if (r.fix?.command) r.fix.command = r.fix.command.replaceAll('{ME}', me);
    const d = r.data as Record<string, any>;
    const info = await repoInfo(d.slug);
    if (!info.ok) {
      r.status = info.status === 404 || info.status === 403 ? 'missing' : 'unknown';
      r.detail = info.status === 404 ? `you (${me}) can't see ${d.slug} at all` : `could not read ${d.slug}: ${info.err}`;
      continue;
    }
    const perms = info.data.permissions ?? {};
    const level = perms.admin ? 'admin' : perms.maintain ? 'maintain' : perms.push ? 'write' : perms.triage ? 'triage' : perms.pull ? 'read' : 'none';

    switch (d.check) {
      case 'repo-access': {
        const ok = d.need === 'push' ? !!perms.push : !!perms.pull;
        r.status = ok ? 'have' : 'missing';
        r.detail = `you have ${level}`;
        if (!ok && d.need === 'push') {
          if (info.data.allow_forking === false) {
            r.detail += '; forking is disabled, so you cannot even open a PR from a fork';
            r.severity = 'blocker';
          } else {
            r.detail += '; forking is allowed, so a PR from a fork is a (slow) workaround';
          }
        }
        break;
      }
      case 'merge-gate': {
        const rules = await ghJson(ctx, `repos/${d.slug}/rules/branches/${encodeURIComponent(d.branch)}`);
        let approvals = 0;
        let codeOwners = false;
        let bypass = 'never';
        if (rules.ok && Array.isArray(rules.data)) {
          for (const rule of rules.data) {
            if (rule.type === 'pull_request') {
              approvals = Math.max(approvals, rule.parameters?.required_approving_review_count ?? 0);
              codeOwners ||= !!rule.parameters?.require_code_owner_review;
              if (rule.ruleset_id) {
                const rs = await ghJson(ctx, `repos/${d.slug}/rulesets/${rule.ruleset_id}`);
                if (rs.ok && rs.data.current_user_can_bypass && rs.data.current_user_can_bypass !== 'never') bypass = rs.data.current_user_can_bypass;
              }
            }
          }
        }
        const classic = await ghJson(ctx, `repos/${d.slug}/branches/${encodeURIComponent(d.branch)}/protection`);
        if (classic.ok) {
          const rp = classic.data.required_pull_request_reviews;
          if (rp) {
            approvals = Math.max(approvals, rp.required_approving_review_count ?? 0);
            codeOwners ||= !!rp.require_code_owner_reviews;
          }
          if (perms.admin && !classic.data.enforce_admins?.enabled && approvals) bypass = 'admin (enforce_admins off)';
        }
        const classicUnknown = !classic.ok && classic.status !== 404;
        if (approvals > 0) {
          r.status = bypass !== 'never' ? 'have' : 'missing';
          r.detail = `${approvals} approving review(s) required${codeOwners ? ' from code owners' : ''} on ${d.branch}; you can't approve your own PR${bypass !== 'never' ? `, but you can bypass (${bypass})` : ''}`;
          if (r.status === 'missing') r.severity = 'blocker';
        } else if (!perms.push) {
          r.status = 'missing';
          r.detail = 'no write access, so you cannot merge';
        } else {
          r.status = classicUnknown ? 'unknown' : 'have';
          r.detail = classicUnknown ? 'no ruleset requires reviews; classic branch protection is not readable without admin' : 'no required reviews found';
        }
        break;
      }
      case 'environment': {
        const envs = await ghJson(ctx, `repos/${d.slug}/environments`);
        if (!envs.ok) {
          r.detail = `could not list environments: ${envs.err}`;
          break;
        }
        const env = (envs.data.environments ?? []).find((e: any) => String(e.name).toLowerCase() === String(d.env).toLowerCase());
        if (!env) {
          r.status = 'missing';
          r.detail = `environment "${d.env}" does not exist yet in ${d.slug} (creating it needs admin)`;
          r.owner = orgOwner(d.slug.split('/')[0], r.owner.hint);
          r.fix = { summary: `Create the "${d.env}" environment`, command: `gh api -X PUT repos/${d.slug}/environments/${encodeURIComponent(d.env)}` };
          break;
        }
        const reviewerRule = (env.protection_rules ?? []).find((p: any) => p.type === 'required_reviewers');
        if (!reviewerRule) {
          r.status = perms.push ? 'have' : 'missing';
          r.detail = 'no required reviewers on this environment';
          break;
        }
        const reviewers: string[] = (reviewerRule.reviewers ?? []).map((x: any) => (x.type === 'Team' ? `team:${x.reviewer?.slug}` : x.reviewer?.login));
        const isReviewer = reviewers.includes(me);
        const selfBlocked = !!reviewerRule.prevent_self_review;
        r.status = isReviewer && !selfBlocked ? 'have' : 'missing';
        r.detail = `required reviewers: ${reviewers.join(', ') || '(none listed)'}${isReviewer ? (selfBlocked ? ' (you are one, but self-review is prevented)' : ' (you are one)') : ''}`;
        if (reviewers.length) r.owner = { ...r.owner, hint: `Environment reviewers: ${reviewers.join(', ')}` };
        break;
      }
      case 'variables': {
        const vars = await ghJson(ctx, `repos/${d.slug}/actions/variables?per_page=100`);
        if (perms.admin) {
          r.status = 'have';
          r.detail = 'you are admin';
        } else {
          r.status = 'missing';
          r.detail = `you have ${level}; managing Actions variables needs admin`;
        }
        if (vars.ok) {
          const have = new Set((vars.data.variables ?? []).map((v: any) => v.name));
          const missing = (d.names as string[]).filter((n) => !have.has(n));
          if (missing.length) r.detail += `; not set at repo level (may be env-level): ${missing.join(', ')}`;
        }
        break;
      }
      case 'secrets': {
        const sec = await ghJson(ctx, `repos/${d.slug}/actions/secrets?per_page=100`);
        if (!sec.ok) {
          r.detail = `can't list secret names with ${level} access (owner can check)`;
          break;
        }
        const have = new Set((sec.data.secrets ?? []).map((v: any) => v.name));
        const missing = (d.names as string[]).filter((n) => !have.has(n));
        r.status = missing.length ? 'missing' : 'have';
        r.detail = missing.length ? `not set at repo level (may be env-level): ${missing.join(', ')}` : 'all set at repo level';
        break;
      }
    }
  }

  // Org membership, once per org (informational on the first repo requirement).
  const orgs = new Set(reqs.map((r) => String((r.data as any)?.slug ?? '').split('/')[0]).filter(Boolean));
  for (const org of orgs) {
    const m = await ghJson(ctx, `user/memberships/orgs/${org}`);
    const first = reqs.find((r) => String((r.data as any)?.slug).startsWith(org + '/') && (r.data as any)?.check === 'repo-access');
    if (first) first.detail = `${first.detail ?? ''}${first.detail ? '; ' : ''}org ${org}: ${m.ok ? `${m.data.role} (${m.data.state})` : 'outside collaborator / not a member'}`;
  }
}

export const github: Provider = { id: ID, title: 'GitHub', scan, plan, whoami, check };
