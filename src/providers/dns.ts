/** DNS: domains in config + cutover wording -> ask whoever hosts the zone. */
import type { CheckContext, PlanContext, Provider, Repo, Requirement, Signal } from '../types.ts';
import { envOfPath, ev, evidenceOf, isTf, isTfvars, matches, req, sig, uniqBy } from '../util.ts';

const ID = 'dns';

function scan(repo: Repo): Signal[] {
  const out: Signal[] = [];
  for (const f of repo.files) {
    if (!(isTfvars(f.path) || isTf(f.path) || /(^|\/)firebase\.json$|(^|\/)vercel\.json$|(^|\/)CNAME$/.test(f.path))) continue;
    for (const [m, line] of matches(f, /^\s*\w*(?:domain|hostname|fqdn)\w*\s*[=:]\s*"([a-z0-9-]+(?:\.[a-z0-9-]+)+\.[a-z]{2,})"/m)) {
      out.push(sig(ID, 'domain', m[1], ev(repo, f, line), { env: envOfPath(f.path) ?? '' }));
    }
  }
  return out;
}

/** example.co.uk-ish apex guess: last two labels, or three for common 2nd-level TLDs. */
export function apexOf(host: string): string {
  const parts = host.split('.');
  const sld = parts.slice(-2).join('.');
  if (/^(co|com|net|org|gov|edu|ac)\.[a-z]{2}$/.test(sld) && parts.length >= 3) return parts.slice(-3).join('.');
  return sld;
}

function plan(ctx: PlanContext): Requirement[] {
  const s = ctx.signals.filter((x) => x.provider === ID);
  const cutover = ctx.task.actions.includes('dns') || ctx.task.actions.includes('migrate');
  if (!s.length || !cutover) return [];
  const byApex = new Map<string, string[]>();
  for (const d of uniqBy(s, (x) => x.value)) {
    const a = apexOf(d.value);
    byApex.set(a, [...(byApex.get(a) ?? []), d.value]);
  }
  return [...byApex].map(([apex, hosts]) =>
    req({
      provider: ID,
      resource: `DNS zone ${apex}`,
      permission: 'create/update records',
      why: `cutover points ${hosts.slice(0, 5).join(', ')}${hosts.length > 5 ? '…' : ''} at the new infra (and domain verification TXT records)`,
      severity: 'needed',
      evidence: evidenceOf(s, (x) => apexOf(x.value) === apex, 4),
      owner: { key: `dns:${apex}`, label: `DNS admin for ${apex}` },
      data: { apex, hosts, check: 'ns' },
      fix: { summary: `When I send the records (CNAME/A/TXT), add them yourself; no account access needed` },
    }),
  );
}

async function check(reqs: Requirement[], ctx: CheckContext): Promise<void> {
  for (const r of reqs) {
    const apex = (r.data as any).apex as string;
    const res = await ctx.exec('dig', ['+short', 'NS', apex], { timeoutMs: 10_000 });
    if (!res.ok) {
      r.detail = res.missing ? 'dig not installed; DNS host unknown' : 'NS lookup failed';
      continue;
    }
    const ns = res.stdout.split('\n').map((l) => l.trim().replace(/\.$/, '')).filter(Boolean);
    const host = ns.some((n) => n.includes('cloudflare')) ? 'Cloudflare' : ns.some((n) => n.includes('googledomains') || n.includes('google')) ? 'Google Cloud DNS' : ns.some((n) => n.includes('awsdns')) ? 'Route 53' : ns.some((n) => n.includes('vercel')) ? 'Vercel' : ns[0] ?? 'unknown';
    r.detail = `zone hosted at ${host} (${ns.slice(0, 2).join(', ')}); you can't edit it from here, the owner adds records`;
    r.owner = { ...r.owner, hint: `DNS host: ${host}` };
    r.status = 'missing';
    if (host === 'Google Cloud DNS') r.detail += ' (if the zone is in a project you get dns.admin on, you can do it yourself)';
  }
}

export const dns: Provider = { id: ID, title: 'DNS', scan, plan, check };
