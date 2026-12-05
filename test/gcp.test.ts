import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyProjects, gcp } from '../src/providers/gcp.ts';
import { parseTask } from '../src/task.ts';
import { fixture } from './helpers.ts';

const TASK = 'migrate staging to new GCP projects in europe-west1';

function ctx(task = TASK) {
  const repo = fixture('gcp-migration', 'acme/infra');
  return { task: parseTask(task), repos: [repo], signals: gcp.scan(repo) };
}

test('scans project ids from tfvars, defaults, workflows, firebaserc, SAs and docs', () => {
  const { signals } = ctx();
  const projects = new Set(signals.filter((s) => s.kind === 'project').map((s) => s.value));
  for (const p of ['acme-app-staging', 'acme-app-prod', 'legacy-app-123456', 'legacy-web-9f3a1']) assert.ok(projects.has(p), `missing ${p}`);
  assert.ok(!projects.has('api'), 'backticked resource names in docs are not projects');
  assert.ok(signals.some((s) => s.kind === 'state-bucket' && s.value === 'acme-tofu-state-abc123'));
  assert.ok(signals.some((s) => s.kind === 'wif-provider' && s.meta?.projectNumber === '123456789'));
  assert.ok(signals.some((s) => s.kind === 'secret' && s.value === 'STAGING_API_KEY'));
  assert.ok(signals.some((s) => s.kind === 'secret-copy' && s.meta?.script === 'scripts/copy-secrets.sh'));
  assert.ok(signals.some((s) => s.kind === 'gcloud-role' && s.value === 'roles/run.admin'));
});

test('never reads tfstate files', () => {
  const repo = fixture('gcp-migration');
  assert.ok(!repo.files.some((f) => f.path.endsWith('.tfstate')));
});

test('classifies targets (task region) vs sources (overridden default, docs)', () => {
  const infos = classifyProjects(ctx());
  const role = (id: string) => infos.find((p) => p.id === id)?.role;
  assert.equal(role('acme-app-staging'), 'target');
  assert.equal(role('acme-app-prod'), 'target');
  assert.equal(role('legacy-app-123456'), 'source');
  assert.equal(role('legacy-web-9f3a1'), 'source');
});

test('plans roles, billing and secret copy for a migration', () => {
  const reqs = gcp.plan(ctx());
  const roles = reqs.find((r) => r.resource === 'GCP project acme-app-staging' && r.permission.startsWith('deploy infra'));
  assert.ok(roles);
  const list = roles.data!.roles as string[];
  for (const r of ['roles/run.admin', 'roles/cloudsql.admin', 'roles/secretmanager.admin', 'roles/iam.serviceAccountAdmin', 'roles/serviceusage.serviceUsageAdmin', 'roles/iam.serviceAccountUser']) {
    assert.ok(list.includes(r), `missing ${r}`);
  }
  assert.equal(roles.severity, 'blocker');
  const prodRoles = reqs.find((r) => r.resource === 'GCP project acme-app-prod' && r.permission.startsWith('deploy infra'));
  assert.equal(prodRoles?.severity, 'nice', 'production is out of scope for a staging task');

  const billing = reqs.find((r) => r.resource === 'GCP project acme-app-staging' && r.permission === 'billing account linked');
  assert.ok(billing?.fix?.command?.includes('gcloud billing projects link acme-app-staging'));
  assert.equal(billing?.owner.key, 'gcp:billing');

  const source = reqs.find((r) => r.resource === 'GCP project legacy-app-123456 (old)');
  assert.ok(source, 'old project needs read + secret copy');
  assert.ok(source.fix?.command?.includes('scripts/copy-secrets.sh legacy-app-123456 acme-app-staging'), source.fix?.command);
  assert.ok(source.fix?.command?.includes('timestamp('), 'fallback grant is time-boxed');

  assert.ok(reqs.some((r) => r.resource === 'GCS bucket acme-tofu-state-abc123'));
});

test('no migration -> no source requirements', () => {
  const reqs = gcp.plan(ctx('deploy staging to cloud run in europe-west1'));
  assert.ok(!reqs.some((r) => r.resource.endsWith('(old)')));
  assert.ok(!reqs.some((r) => r.permission === 'billing account linked'), 'plain deploy does not ask for billing');
});

test('intent.projectRoles overrides the heuristic', () => {
  const c = ctx();
  c.task.projectRoles = { 'acme-app-prod': 'ignore', 'legacy-web-9f3a1': 'related' };
  const infos = classifyProjects(c);
  assert.ok(!infos.some((p) => p.id === 'acme-app-prod'));
  assert.equal(infos.find((p) => p.id === 'legacy-web-9f3a1')?.role, 'related');
  assert.ok(!gcp.plan(c).some((r) => r.resource.includes('acme-app-prod')));
});
