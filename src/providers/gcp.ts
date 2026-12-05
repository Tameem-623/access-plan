import { firstLine } from '../exec.ts';
import { envRelevant } from '../task.ts';
import type { CheckContext, Owner, PlanContext, Provider, Repo, Requirement, Signal } from '../types.ts';
import { envOfPath, ev, evidenceOf, groupBy, isDoc, isShell, isTf, isTfvars, isWorkflow, matches, req, sh, sig, uniqBy } from '../util.ts';

const ID = 'gcp';

/** Terraform resource type prefix -> narrowest predefined role that can manage it. */
const TF_ROLE: [RegExp, string][] = [
  [/^google_cloud_run(_v2)?_(service|job)$/, 'roles/run.admin'],
  [/^google_cloud_run/, 'roles/run.admin'],
  [/^google_sql_/, 'roles/cloudsql.admin'],
  [/^google_storage_bucket/, 'roles/storage.admin'],
  [/^google_secret_manager_/, 'roles/secretmanager.admin'],
  [/^google_service_account(_iam_\w+)?$/, 'roles/iam.serviceAccountAdmin'],
  [/^google_project_iam_/, 'roles/resourcemanager.projectIamAdmin'],
  [/^google_iam_workload_identity_pool/, 'roles/iam.workloadIdentityPoolAdmin'],
  [/^google_project_service$/, 'roles/serviceusage.serviceUsageAdmin'],
  [/^google_firebase_hosting/, 'roles/firebasehosting.admin'],
  [/^google_firebase/, 'roles/firebase.admin'],
  [/^google_firestore_/, 'roles/datastore.owner'],
  [/^google_dns_/, 'roles/dns.admin'],
  [/^google_cloud_scheduler_/, 'roles/cloudscheduler.admin'],
  [/^google_cloud_tasks_/, 'roles/cloudtasks.admin'],
  [/^google_pubsub_/, 'roles/pubsub.admin'],
  [/^google_artifact_registry_/, 'roles/artifactregistry.admin'],
  [/^google_compute_(network|subnetwork|router|address|global_address|firewall)/, 'roles/compute.networkAdmin'],
  [/^google_compute_(backend|url_map|target|global_forwarding|managed_ssl|security_policy|region_network_endpoint)/, 'roles/compute.loadBalancerAdmin'],
  [/^google_service_networking_/, 'roles/servicenetworking.networksAdmin'],
  [/^google_vpc_access_/, 'roles/vpcaccess.admin'],
  [/^google_kms_/, 'roles/cloudkms.admin'],
  [/^google_monitoring_/, 'roles/monitoring.editor'],
  [/^google_logging_/, 'roles/logging.configWriter'],
  [/^google_bigquery_/, 'roles/bigquery.admin'],
  [/^google_redis_/, 'roles/redis.admin'],
  [/^google_cloudbuild/, 'roles/cloudbuild.builds.editor'],
  [/^google_cloudfunctions/, 'roles/cloudfunctions.admin'],
  [/^google_identity_platform/, 'roles/identityplatform.admin'],
  [/^google_project_iam_custom_role/, 'roles/iam.roleAdmin'],
];

/** gcloud command group -> role. */
const GCLOUD_ROLE: [RegExp, string][] = [
  [/gcloud\s+run\s+(deploy|services|jobs)/, 'roles/run.admin'],
  [/gcloud\s+sql\s+(export|import)/, 'roles/cloudsql.admin'],
  [/gcloud\s+secrets\s+(create|versions\s+add)/, 'roles/secretmanager.admin'],
  [/gcloud\s+(storage|alpha storage)\s+|gsutil\s+/, 'roles/storage.admin'],
  [/gcloud\s+builds\s+submit/, 'roles/cloudbuild.builds.editor'],
  [/gcloud\s+artifacts\s+/, 'roles/artifactregistry.admin'],
  [/firebase\s+deploy|gcloud\s+firebase/, 'roles/firebasehosting.admin'],
  [/gcloud\s+services\s+enable/, 'roles/serviceusage.serviceUsageAdmin'],
  [/gcloud\s+iam\s+service-accounts\s+create/, 'roles/iam.serviceAccountAdmin'],
  [/gcloud\s+kms\s+/, 'roles/cloudkms.admin'],
  [/gcloud\s+projects\s+add-iam-policy-binding/, 'roles/resourcemanager.projectIamAdmin'],
];

/** One representative permission per role, used with projects.testIamPermissions. */
export const ROLE_PERMS: Record<string, string[]> = {
  'roles/run.admin': ['run.services.create', 'run.services.setIamPolicy'],
  'roles/cloudsql.admin': ['cloudsql.instances.create', 'cloudsql.instances.export'],
  'roles/storage.admin': ['storage.buckets.create'],
  'roles/secretmanager.admin': ['secretmanager.secrets.create', 'secretmanager.versions.add'],
  'roles/iam.serviceAccountAdmin': ['iam.serviceAccounts.create'],
  'roles/iam.serviceAccountUser': ['iam.serviceAccounts.actAs'],
  'roles/resourcemanager.projectIamAdmin': ['resourcemanager.projects.setIamPolicy'],
  'roles/iam.workloadIdentityPoolAdmin': ['iam.workloadIdentityPools.create'],
  'roles/serviceusage.serviceUsageAdmin': ['serviceusage.services.enable'],
  'roles/firebase.admin': ['firebase.projects.update'],
  'roles/firebasehosting.admin': ['firebasehosting.sites.update'],
  'roles/datastore.owner': ['datastore.databases.create'],
  'roles/dns.admin': ['dns.managedZones.create'],
  'roles/cloudscheduler.admin': ['cloudscheduler.jobs.create'],
  'roles/cloudtasks.admin': ['cloudtasks.queues.create'],
  'roles/pubsub.admin': ['pubsub.topics.create'],
  'roles/artifactregistry.admin': ['artifactregistry.repositories.create'],
  'roles/compute.networkAdmin': ['compute.networks.create'],
  'roles/compute.loadBalancerAdmin': ['compute.urlMaps.create'],
  'roles/servicenetworking.networksAdmin': ['servicenetworking.services.addPeering'],
  'roles/vpcaccess.admin': ['vpcaccess.connectors.create'],
  'roles/cloudkms.admin': ['cloudkms.keyRings.create'],
  'roles/monitoring.editor': ['monitoring.alertPolicies.create'],
  'roles/logging.configWriter': ['logging.logMetrics.create'],
  'roles/bigquery.admin': ['bigquery.datasets.create'],
  'roles/redis.admin': ['redis.instances.create'],
  'roles/cloudbuild.builds.editor': ['cloudbuild.builds.create'],
  'roles/cloudfunctions.admin': ['cloudfunctions.functions.create'],
  'roles/identityplatform.admin': ['identitytoolkit.tenants.create'],
  'roles/iam.roleAdmin': ['iam.roles.create'],
  'roles/viewer': ['resourcemanager.projects.get'],
  'roles/secretmanager.secretAccessor': ['secretmanager.versions.access'],
  'roles/cloudsql.viewer': ['cloudsql.instances.get'],
  'roles/storage.objectViewer': ['storage.objects.get'],
};

const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const isProjectId = (s: string) => PROJECT_ID_RE.test(s) && s.includes('-') && !/^(my|your|example|project|some)-/.test(s) && !s.includes('${');

function scan(repo: Repo): Signal[] {
  const out: Signal[] = [];
  for (const f of repo.files) {
    const env = envOfPath(f.path) ?? '';
    const fileRegion = f.content.match(/^\s*(?:region|GCP_REGION|location)\s*[=:]\s*"?([a-z]+-[a-z]+\d)"?/m)?.[1] ?? '';
    const P = (value: string, line: number, source: string, extra: Record<string, string> = {}) => {
      if (isProjectId(value)) out.push(sig(ID, 'project', value, ev(repo, f, line), { source, env, region: fileRegion, ...extra }));
    };

    if (isTfvars(f.path)) {
      for (const [m, line] of matches(f, /^\s*(?:project_id|project|gcp_project(?:_id)?)\s*=\s*"([^"]+)"/m)) P(m[1], line, 'tfvars');
    }
    if (isTf(f.path)) {
      for (const [m, line] of matches(f, /variable\s+"(?:project_id|project|gcp_project(?:_id)?)"\s*\{[^}]*?default\s*=\s*"([^"]+)"/s)) P(m[1], line, 'default');
      for (const [m, line] of matches(f, /^\s*resource\s+"(google_[a-z0-9_]+)"/m)) out.push(sig(ID, 'tf-resource', m[1], ev(repo, f, line), { env }));
      for (const [m, line] of matches(f, /backend\s+"gcs"\s*\{[^}]*?bucket\s*=\s*"([^"]+)"/s)) out.push(sig(ID, 'state-bucket', m[1], ev(repo, f, line)));
      for (const [, line] of matches(f, /\bbilling_account\b/)) out.push(sig(ID, 'billing', 'billing_account', ev(repo, f, line)));
      for (const [m, line] of matches(f, /\bsecret_id\s*=\s*"([A-Za-z0-9_-]+)"/)) out.push(sig(ID, 'secret', m[1], ev(repo, f, line), { env }));
    }
    if (isTfvars(f.path)) {
      for (const [m, line] of matches(f, /^\s*\w*state_bucket\w*\s*=\s*"([^"]+)"/m)) out.push(sig(ID, 'state-bucket', m[1], ev(repo, f, line)));
      for (const [m, line] of matches(f, /^\s*\w*(?:domain|hostname)\w*\s*=\s*"([a-z0-9.-]+\.[a-z]{2,})"/m)) out.push(sig(ID, 'domain', m[1], ev(repo, f, line), { env }));
    }
    if (isWorkflow(f.path)) {
      for (const [m, line] of matches(f, /^\s*(?:GCP_PROJECT(?:_ID)?|GOOGLE_CLOUD_PROJECT|PROJECT_ID|project_id)\s*:\s*['"]?([a-z][a-z0-9-]+)['"]?\s*$/m)) P(m[1], line, 'workflow');
      for (const [m, line] of matches(f, /^\s*(?:GCS_STATE_BUCKET|TF_STATE_BUCKET|TOFU_STATE_BUCKET)\s*:\s*['"]?([a-z0-9][a-z0-9._-]+)['"]?\s*$/m)) out.push(sig(ID, 'state-bucket', m[1], ev(repo, f, line)));
      for (const [m, line] of matches(f, /\|\|\s*'([a-z0-9][a-z0-9._-]*tofu[a-z0-9._-]*|[a-z0-9][a-z0-9._-]*state[a-z0-9._-]*)'/)) out.push(sig(ID, 'state-bucket', m[1], ev(repo, f, line)));
      if (/google-github-actions\/auth/.test(f.content)) out.push(sig(ID, 'wif-auth', f.path, ev(repo, f, 1)));
    }
    if (f.path === '.firebaserc' || f.path.endsWith('/.firebaserc')) {
      try {
        const rc = JSON.parse(f.content);
        for (const [alias, id] of Object.entries(rc.projects ?? {})) P(String(id), 1, 'firebaserc', { alias, env: envOfPath(alias) ?? env });
      } catch {
        /* ignore malformed */
      }
    }
    if (/(^|\/)firebase\.json$/.test(f.path)) out.push(sig(ID, 'tf-resource', 'firebase_json_hosting', ev(repo, f, 1)));

    // WIF providers and service accounts anywhere (workflows, tf, docs).
    for (const [m, line] of matches(f, /projects\/(\d{6,})\/locations\/global\/workloadIdentityPools\/([\w-]+)\/providers\/([\w-]+)/)) {
      out.push(sig(ID, 'wif-provider', m[0], ev(repo, f, line), { projectNumber: m[1] }));
    }
    for (const [m, line] of matches(f, /\b([a-z][a-z0-9-]{4,29})@([a-z][a-z0-9-]{4,28}[a-z0-9])\.iam\.gserviceaccount\.com\b/)) {
      out.push(sig(ID, 'service-account', `${m[1]}@${m[2]}.iam.gserviceaccount.com`, ev(repo, f, line), { project: m[2] }));
      if (!isDoc(f.path)) P(m[2], line, 'service-account');
    }
    for (const [m, line] of matches(f, /"([a-z0-9-]+)\.googleapis\.com"/)) out.push(sig(ID, 'api', `${m[1]}.googleapis.com`, ev(repo, f, line)));

    // gcloud / gsutil usage in scripts, workflows and docs.
    if (isShell(f.path) || isWorkflow(f.path) || isDoc(f.path)) {
      for (const [m, line] of matches(f, /^.*\b(?:gcloud|gsutil|firebase)\b.*$/m)) {
        const cmd = m[0];
        for (const p of cmd.matchAll(/--project[= ]([a-z][a-z0-9-]+)/g)) P(p[1], line, isDoc(f.path) ? 'doc-command' : 'gcloud-flag');
        for (const [re, role] of GCLOUD_ROLE) if (re.test(cmd) && !isDoc(f.path)) out.push(sig(ID, 'gcloud-role', role, ev(repo, f, line), { env }));
        // A pipe from `secrets versions access --project=OLD` into `versions add --project=NEW` is a secret copy.
        if (/secrets\s+versions\s+access/.test(cmd)) {
          const projects = [...cmd.matchAll(/--project[= ]([a-z][a-z0-9-]+)/g)].map((x) => x[1]);
          out.push(sig(ID, 'secret-copy', f.path, ev(repo, f, line), { from: projects[0] ?? '', to: projects[1] ?? '', script: isShell(f.path) ? f.path : '' }));
        }
        for (const s of cmd.matchAll(/--secret[= ]([A-Za-z0-9_-]+)/g)) if (!/^(NAME|SECRET|\$)/.test(s[1])) out.push(sig(ID, 'secret', s[1], ev(repo, f, line), { env }));
        if (/gcloud\s+billing/.test(cmd)) out.push(sig(ID, 'billing', 'gcloud billing', ev(repo, f, line)));
      }
    }
    // Docs: projects called old/legacy/retired are migration sources.
    if (isDoc(f.path)) {
      for (const [m, line] of matches(f, /^.*\b(old|legacy|retire\w*|previous|former|source|deprecated)\b.*$/im)) {
        // Only backticked ids that directly follow "project(s)", e.g. "old project `x`", "old projects (`x`, `y`)".
        for (const grp of m[0].matchAll(/\bprojects?\b[^.`'\n]{0,15}((?:`[a-z][a-z0-9-]{4,28}[a-z0-9]`[,\s]*(?:and\s+|or\s+)?)+)/gi)) {
          for (const t of grp[1].matchAll(/`([a-z][a-z0-9-]{4,28}[a-z0-9])`/g)) P(t[1], line, 'doc-old');
        }
        for (const t of m[0].matchAll(/`(gen-lang-client-\d+)`/g)) P(t[1], line, 'doc-old');
      }
      for (const [m, line] of matches(f, /\borg(?:anization)?\b[^\n`]*`([a-z0-9.-]+\.[a-z]{2,})`\s*\/\s*`(\d{6,})`/i)) out.push(sig(ID, 'org', m[2], ev(repo, f, line), { domain: m[1] }));
    }
  }
  return out;
}

export type ProjectRole = 'target' | 'source' | 'related';


export interface ProjectInfo {
  id: string;
  role: ProjectRole;
  envs: string[];
  regions: string[];
  repos: string[];
  sources: string[];
}

/** Decide which projects are migration targets vs sources. Heuristic, and shown as such in the report. */
export function classifyProjects(ctx: PlanContext): ProjectInfo[] {
  const { task } = ctx;
  const ps = ctx.signals.filter((s) => s.provider === ID && s.kind === 'project');
  const copies = ctx.signals.filter((s) => s.provider === ID && s.kind === 'secret-copy');
  const byId = groupBy(ps, (s) => s.value);
  const migrating = task.actions.includes('migrate');
  const infos: ProjectInfo[] = [];
  for (const [id, sigs] of byId) {
    const sources = [...new Set(sigs.map((s) => s.meta?.source ?? ''))];
    const regions = [...new Set(sigs.map((s) => s.meta?.region ?? '').filter(Boolean))];
    const envs = [...new Set(sigs.map((s) => s.meta?.env ?? '').filter(Boolean))];
    const repos = [...new Set(sigs.map((s) => s.evidence.repo))];
    const inTaskRegion = task.regions.length > 0 && regions.some((r) => task.regions.includes(r));
    const copyFrom = copies.some((c) => c.meta?.from === id);
    const copyTo = copies.some((c) => c.meta?.to === id);
    // A default that the repo's region-tagged tfvars override is the old project.
    const overriddenDefault =
      sources.every((s) => s === 'default' || s === 'doc-command' || s === 'doc-old' || s === 'gcloud-flag') &&
      ps.some((o) => o.value !== id && repos.includes(o.evidence.repo) && o.meta?.source === 'tfvars' && (task.regions.length === 0 || task.regions.includes(o.meta?.region ?? '')));
    let role: ProjectRole = 'related';
    if (inTaskRegion || copyTo) role = 'target';
    if (migrating && (copyFrom || sources.includes('doc-old') || overriddenDefault) && !copyTo && !(inTaskRegion && sources.includes('tfvars'))) role = 'source';
    if (!migrating && role === 'related' && sources.includes('tfvars')) role = 'target';
    const override = task.projectRoles?.[id];
    if (override === 'ignore') continue;
    if (override) role = override;
    infos.push({ id, role, envs, regions, repos, sources });
  }
  return infos.sort((a, b) => a.role.localeCompare(b.role) || a.id.localeCompare(b.id));
}

const projectOwner = (p: string): Owner => ({ key: `gcp:project:${p}`, label: `Owner of GCP project ${p}` });
const BILLING_OWNER: Owner = { key: 'gcp:billing', label: 'GCP billing account admin' };

function expiry(days = 7): string {
  return new Date(Date.now() + days * 864e5).toISOString().replace(/\.\d+Z$/, 'Z');
}

function bindCmd(project: string, roles: string[], timeBound: boolean): string {
  const cond = timeBound ? ` --condition=${sh(`expression=request.time < timestamp("${expiry()}"),title=access-plan-temporary`)}` : ' --condition=None';
  return roles.map((r) => `gcloud projects add-iam-policy-binding ${project} --member=user:{ME} --role=${r}${cond}`).join('\n');
}

function tfSnippet(project: string, roles: string[]): string {
  return [
    `resource "google_project_iam_member" "contractor_${project.replace(/[^a-z0-9]/g, '_')}" {`,
    `  for_each = toset([${roles.map((r) => `"${r}"`).join(', ')}])`,
    `  project  = "${project}"`,
    `  role     = each.value`,
    `  member   = "user:{ME}"`,
    `}`,
  ].join('\n');
}

function plan(ctx: PlanContext): Requirement[] {
  const { task, signals } = ctx;
  const s = signals.filter((x) => x.provider === ID);
  if (!s.some((x) => x.kind === 'project')) return [];
  const out: Requirement[] = [];
  const projects = classifyProjects(ctx);
  const creating = task.actions.includes('create') || task.actions.includes('migrate') || task.newInfra;
  const changing = task.actions.some((a) => a !== 'read');

  for (const p of projects) {
    const relevant = p.envs.length === 0 || p.envs.some((e) => envRelevant(task, e));
    const evid = evidenceOf(s, (x) => x.kind === 'project' && x.value === p.id);
    const roleNote = `classified as ${p.role} (${p.sources.join(', ')}${p.regions.length ? `; region ${p.regions.join(', ')}` : ''}${p.envs.length ? `; env ${p.envs.join(', ')}` : ''})`;

    if (p.role === 'target' && changing) {
      // Roles from the terraform resources and gcloud commands in the repos that use this project.
      const inRepos = (x: Signal) => p.repos.includes(x.evidence.repo);
      const roles = new Set<string>(['roles/viewer']);
      for (const r of s.filter((x) => inRepos(x) && x.kind === 'tf-resource')) {
        const hit = TF_ROLE.find(([re]) => re.test(r.value));
        if (hit) roles.add(hit[1]);
        if (r.value === 'firebase_json_hosting') roles.add('roles/firebasehosting.admin');
      }
      for (const r of s.filter((x) => inRepos(x) && x.kind === 'gcloud-role')) roles.add(r.value);
      if (roles.has('roles/run.admin')) roles.add('roles/iam.serviceAccountUser');
      const roleList = [...roles];
      out.push(
        req({
          provider: ID,
          resource: `GCP project ${p.id}`,
          permission: `deploy infra: ${roleList.length} roles`,
          why: `target of the task; terraform/scripts in ${p.repos.join(', ')} manage these resources. ${roleNote}`,
          severity: relevant ? 'blocker' : 'nice',
          evidence: evid,
          owner: projectOwner(p.id),
          data: { project: p.id, roles: roleList, check: 'project-roles' },
          fix: {
            summary: `Grant me ${roleList.length} roles on ${p.id} (or roles/editor + roles/resourcemanager.projectIamAdmin if you prefer fewer bindings)`,
            command: bindCmd(p.id, roleList, false),
            terraform: tfSnippet(p.id, roleList),
          },
        }),
      );
      if (creating) {
        out.push(
          req({
            provider: ID,
            resource: `GCP project ${p.id}`,
            permission: 'billing account linked',
            why: 'a new project cannot enable paid APIs (Cloud Run, Cloud SQL, KMS...) until billing is linked',
            severity: relevant ? 'blocker' : 'nice',
            evidence: evidenceOf(s, (x) => (x.kind === 'project' && x.value === p.id) || x.kind === 'billing', 3),
            owner: BILLING_OWNER,
            data: { project: p.id, check: 'billing' },
            fix: {
              summary: `Link ${p.id} to the billing account (no billing access for me needed)`,
              command: `gcloud billing projects link ${p.id} --billing-account={BILLING_ACCOUNT}`,
            },
          }),
        );
      }
    }

    if (p.role === 'source' && task.actions.includes('migrate')) {
      const copy = s.find((x) => x.kind === 'secret-copy' && x.meta?.script && (x.meta.from === p.id || p.repos.includes(x.evidence.repo)));
      const inRepos = (x: Signal) => p.repos.includes(x.evidence.repo);
      const hasSql = s.some((x) => inRepos(x) && x.kind === 'tf-resource' && x.value.startsWith('google_sql_'));
      const hasBuckets = s.some((x) => inRepos(x) && x.kind === 'tf-resource' && x.value.startsWith('google_storage_bucket'));
      const roles = ['roles/viewer', 'roles/secretmanager.secretAccessor', ...(hasSql ? ['roles/cloudsql.viewer'] : []), ...(hasBuckets ? ['roles/storage.objectViewer'] : [])];
      const sameRepoTargets = copy ? projects.filter((t) => t.role === 'target' && t.repos.includes(copy.evidence.repo)) : [];
      const target = sameRepoTargets.find((t) => t.envs.some((e) => envRelevant(task, e)))?.id ?? sameRepoTargets[0]?.id ?? projects.find((t) => t.role === 'target' && t.repos.some((r) => p.repos.includes(r)) && t.envs.some((e) => envRelevant(task, e)))?.id ??
        projects.find((t) => t.role === 'target' && t.repos.some((r) => p.repos.includes(r)))?.id;
      out.push(
        req({
          provider: ID,
          resource: `GCP project ${p.id} (old)`,
          permission: 'read config + copy secret values',
          why: `migration source: secrets${hasSql ? ', the database' : ''}${hasBuckets ? ', bucket data' : ''} must move to the new project. ${roleNote}`,
          severity: relevant ? 'blocker' : 'needed',
          evidence: evid,
          owner: projectOwner(p.id),
          data: { project: p.id, roles, check: 'project-roles', source: true },
          fix: copy
            ? {
                summary: `Easiest: you run the repo's copy script yourself (values never leave your terminal). Or grant me read + secretAccessor for 7 days.`,
                command: `# from a checkout of ${copy.evidence.repo}:\n${copy.meta!.script} ${p.id} ${target ?? '<new-project>'} <PREFIX_> --apply\n\n# or, time-boxed access for me:\n${bindCmd(p.id, roles, true)}`,
              }
            : {
                summary: `Easiest: copy the secret values from ${p.id} to ${target ?? 'the new project'} yourself with the loop below (values go through a pipe, never printed). Or grant me read + secretAccessor for 7 days.`,
                command: `# copies the latest version of every secret that also exists in the new project; prints names only\nOLD=${p.id} NEW=${target ?? '<new-project>'}\nfor s in $(gcloud secrets list --project="$OLD" --format='value(name.basename())'); do\n  gcloud secrets describe "$s" --project="$NEW" >/dev/null 2>&1 || { echo "skip $s (not in $NEW)"; continue; }\n  gcloud secrets versions access latest --secret="$s" --project="$OLD" | gcloud secrets versions add "$s" --project="$NEW" --data-file=- >/dev/null && echo "copied $s"\ndone\n\n# or, time-boxed access for me:\n${bindCmd(p.id, roles, true)}`,
              },
        }),
      );
    }
  }

  // Terraform state buckets: whoever runs plan/apply needs object access.
  for (const b of uniqBy(s.filter((x) => x.kind === 'state-bucket'), (x) => x.value)) {
    if (!changing) break;
    out.push(
      req({
        provider: ID,
        resource: `GCS bucket ${b.value}`,
        permission: 'read/write terraform state',
        why: 'tofu/terraform state lives here; local plans and imports need it',
        severity: 'needed',
        evidence: evidenceOf(s, (x) => x.kind === 'state-bucket' && x.value === b.value),
        owner: { key: `gcp:bucket:${b.value}`, label: `Owner of the project holding gs://${b.value}` },
        data: { bucket: b.value, check: 'bucket' },
        fix: {
          summary: `Grant me objectAdmin on the state bucket gs://${b.value} (that bucket only)`,
          command: `gcloud storage buckets add-iam-policy-binding gs://${b.value} --member=user:{ME} --role=roles/storage.objectAdmin`,
        },
      }),
    );
  }
  return out;
}

// ---------- read-only checks ----------

interface Api {
  get(url: string): Promise<{ status: number; body: any }>;
  post(url: string, body: unknown): Promise<{ status: number; body: any }>;
}

async function makeApi(ctx: CheckContext): Promise<Api | { error: string }> {
  const args = ['auth', 'print-access-token'];
  if (ctx.options.gcloudAccount) args.push(`--account=${ctx.options.gcloudAccount}`);
  const t = await ctx.exec('gcloud', args, { timeoutMs: 30_000 });
  if (t.missing) return { error: 'gcloud not installed' };
  if (!t.ok) return { error: `gcloud auth failed: ${firstLine(t.stderr)}` };
  const token = t.stdout.trim(); // kept in memory only, never printed
  const call = async (url: string, init: RequestInit) => {
    try {
      const res = await fetch(url, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } });
      let body: any = undefined;
      try {
        body = await res.json();
      } catch {
        /* empty */
      }
      return { status: res.status, body };
    } catch (e) {
      return { status: 0, body: { error: { message: (e as Error).message } } };
    }
  };
  return {
    get: (url) => call(url, { method: 'GET' }),
    post: (url, body) => call(url, { method: 'POST', body: JSON.stringify(body) }),
  };
}

const errMsg = (b: any) => String(b?.error?.message ?? b?.error ?? 'error').split('\n')[0].slice(0, 160);

/** testIamPermissions, retrying one-by-one if the batch has an invalid permission name. */
async function testPerms(api: Api, project: string, perms: string[]): Promise<{ status: number; granted: Set<string>; error?: string }> {
  const url = `https://cloudresourcemanager.googleapis.com/v1/projects/${project}:testIamPermissions`;
  const r = await api.post(url, { permissions: perms });
  if (r.status === 200) return { status: 200, granted: new Set(r.body?.permissions ?? []) };
  if (r.status === 400) {
    const granted = new Set<string>();
    for (const p of perms) {
      const one = await api.post(url, { permissions: [p] });
      if (one.status === 200) for (const g of one.body?.permissions ?? []) granted.add(g);
    }
    return { status: 200, granted };
  }
  return { status: r.status, granted: new Set(), error: errMsg(r.body) };
}

async function whoami(ctx: Omit<CheckContext, 'identity'>): Promise<string | undefined> {
  if (ctx.options.gcloudAccount) return ctx.options.gcloudAccount;
  const r = await ctx.exec('gcloud', ['config', 'get-value', 'account']);
  return r.ok ? r.stdout.trim() || undefined : undefined;
}

async function check(reqs: Requirement[], ctx: CheckContext): Promise<void> {
  const me = ctx.identity.gcp;
  const api = await makeApi(ctx);
  if ('error' in api) {
    for (const r of reqs) r.detail = `${api.error}${ctx.options.gcloudAccount ? '' : ' (try --gcloud-account=you@domain)'}`;
    return;
  }
  // Billing account to suggest: from any visible project that has one.
  const billingAccounts = new Set<string>();
  const projectsSeen = new Map<string, { status: number; parent?: string; error?: string }>();
  const describe = async (p: string) => {
    if (!projectsSeen.has(p)) {
      const r = await api.get(`https://cloudresourcemanager.googleapis.com/v1/projects/${p}`);
      projectsSeen.set(p, { status: r.status, parent: r.body?.parent ? `${r.body.parent.type}/${r.body.parent.id}` : undefined, error: r.status === 200 ? undefined : errMsg(r.body) });
    }
    return projectsSeen.get(p)!;
  };

  for (const r of reqs) {
    const d = r.data as Record<string, any>;
    if (d.check === 'project-roles') {
      const desc = await describe(d.project);
      if (desc.status !== 200) {
        r.status = 'missing';
        r.detail = desc.status === 403 || desc.status === 404 ? `you (${me}) can't see project ${d.project} (it may not exist yet, or you have no role on it)` : `could not read project: ${desc.error}`;
        continue;
      }
      const roles: string[] = d.roles;
      const perms = [...new Set(roles.flatMap((x) => ROLE_PERMS[x] ?? []))];
      const t = await testPerms(api, d.project, perms);
      if (t.status !== 200) {
        r.detail = `testIamPermissions failed: ${t.error}`;
        continue;
      }
      const missingRoles = roles.filter((x) => (ROLE_PERMS[x] ?? []).some((p) => !t.granted.has(p)));
      r.status = missingRoles.length ? 'missing' : 'have';
      r.detail = missingRoles.length ? `missing ${missingRoles.length}/${roles.length}: ${missingRoles.join(', ')}` : `all ${roles.length} roles' permissions granted`;
      if (desc.parent) r.detail += ` (parent ${desc.parent})`;
      if (missingRoles.length && r.fix?.command) {
        // Narrow the fix to what is actually missing.
        r.fix.command = r.fix.command
          .split('\n')
          .filter((line) => !line.includes('--role=') || missingRoles.some((m) => line.includes(`--role=${m} `) || line.endsWith(`--role=${m}`)))
          .join('\n');
        if (r.fix.terraform) r.fix.terraform = tfSnippet(d.project, missingRoles);
        if (!d.source) r.fix.summary = `Grant me ${missingRoles.length} role(s) on ${d.project} (or roles/editor + roles/resourcemanager.projectIamAdmin if you prefer fewer bindings)`;
      }
    } else if (d.check === 'billing') {
      const b = await api.get(`https://cloudbilling.googleapis.com/v1/projects/${d.project}/billingInfo`);
      if (b.status === 200) {
        if (b.body.billingAccountName) billingAccounts.add(String(b.body.billingAccountName).replace('billingAccounts/', ''));
        r.status = b.body.billingEnabled ? 'have' : 'missing';
        r.detail = b.body.billingEnabled ? `linked to ${b.body.billingAccountName}` : 'no billing account linked';
      } else {
        r.status = 'unknown';
        r.detail = `can't read billing info (${b.status}): ${errMsg(b.body)}`;
        if (b.status === 403 || b.status === 404) r.status = 'missing';
      }
    } else if (d.check === 'bucket') {
      const q = ['storage.objects.get', 'storage.objects.create', 'storage.objects.list'].map((p) => `permissions=${p}`).join('&');
      const b = await api.get(`https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(d.bucket)}/iam/testPermissions?${q}`);
      if (b.status === 200) {
        const granted: string[] = b.body?.permissions ?? [];
        r.status = granted.length >= 3 ? 'have' : 'missing';
        r.detail = granted.length ? `granted: ${granted.join(', ')}` : 'no object permissions';
      } else {
        r.status = b.status === 403 ? 'missing' : 'unknown';
        r.detail = b.status === 404 ? 'bucket does not exist yet (the bootstrap creates it; nothing to ask)' : `can't test bucket (${b.status}): ${errMsg(b.body)}`;
        if (b.status === 404) r.severity = 'nice';
      }
    }
  }

  // Also look at the billing of visible source projects to suggest an account id.
  for (const [p, info] of projectsSeen) {
    if (info.status !== 200 || billingAccounts.size) continue;
    const b = await api.get(`https://cloudbilling.googleapis.com/v1/projects/${p}/billingInfo`);
    if (b.status === 200 && b.body.billingAccountName) billingAccounts.add(String(b.body.billingAccountName).replace('billingAccounts/', ''));
  }
  const accounts = await api.get('https://cloudbilling.googleapis.com/v1/billingAccounts');
  const visible: string[] = accounts.status === 200 ? (accounts.body?.billingAccounts ?? []).map((a: any) => String(a.name).replace('billingAccounts/', '')) : [];
  let canLinkMyself = false;
  for (const a of visible) {
    const t = await api.post(`https://cloudbilling.googleapis.com/v1/billingAccounts/${a}:testIamPermissions`, { permissions: ['billing.resourceAssociations.create'] });
    if (t.status === 200 && (t.body?.permissions ?? []).length) canLinkMyself = true;
    billingAccounts.add(a);
  }
  const acct = [...billingAccounts][0];
  for (const r of reqs) {
    if (r.fix?.command) {
      r.fix.command = r.fix.command.replaceAll('{ME}', me ?? 'YOU@example.com');
      if (acct) r.fix.command = r.fix.command.replaceAll('{BILLING_ACCOUNT}', acct);
      else r.fix.command = r.fix.command.replaceAll('{BILLING_ACCOUNT}', '<BILLING_ACCOUNT_ID>');
    }
    if (r.fix?.terraform) r.fix.terraform = r.fix.terraform.replaceAll('{ME}', me ?? 'YOU@example.com');
    if ((r.data as any)?.check === 'billing' && r.status === 'missing') {
      r.detail += canLinkMyself ? '; you can link it yourself (you have billing.resourceAssociations.create)' : `; you have no billing.user role on ${visible.length ? 'the visible billing account(s)' : 'any billing account'}`;
      if (canLinkMyself) r.status = 'have';
    }
  }
}

export const gcp: Provider = { id: ID, title: 'Google Cloud', scan, plan, whoami, check };
