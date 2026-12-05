import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { gcp } from '../src/providers/gcp.ts';
import { parseTask } from '../src/task.ts';
import { fixture, mockExec } from './helpers.ts';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function respond(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('check: invisible old project, unlinked billing, partially granted roles (read-only calls only)', async () => {
  const repo = fixture('gcp-migration', 'acme/infra');
  const signals = gcp.scan(repo);
  const task = parseTask('migrate staging to new GCP projects in europe-west1');
  const reqs = gcp.plan({ task, repos: [repo], signals });
  const methods: string[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    methods.push(`${init?.method} ${u.split('?')[0]}`);
    if (u.includes('/projects/legacy-')) return respond(403, { error: { message: 'denied' } });
    if (u.endsWith('/projects/acme-app-staging') || u.endsWith('/projects/acme-app-prod')) return respond(200, { projectId: 'x', parent: { type: 'organization', id: '42' } });
    if (u.includes(':testIamPermissions') && u.includes('cloudresourcemanager')) {
      const asked: string[] = JSON.parse(String(init?.body)).permissions;
      return respond(200, { permissions: asked.filter((p) => !p.startsWith('cloudsql.')) });
    }
    if (u.endsWith('/billingInfo')) return respond(200, { billingEnabled: false, billingAccountName: '' });
    if (u.endsWith('/billingAccounts')) return respond(200, { billingAccounts: [{ name: 'billingAccounts/0000-AAAA' }] });
    if (u.includes('billingAccounts/0000-AAAA:testIamPermissions')) return respond(200, {});
    if (u.includes('storage.googleapis.com')) return respond(404, { error: { message: 'Not Found' } });
    return respond(404, {});
  }) as typeof fetch;
  const exec = mockExec([['gcloud auth print-access-token', { stdout: 'ya29.fake-token\n' }]]);
  await gcp.check!(reqs, { task, repos: [repo], signals, exec, identity: { gcp: 'me@acme.dev' }, options: { gcloudAccount: 'me@acme.dev' }, log: () => {} });

  const find = (res: string, perm: string) => reqs.find((r) => r.resource === res && r.permission.startsWith(perm))!;
  const old = find('GCP project legacy-app-123456 (old)', 'read config');
  assert.equal(old.status, 'missing');
  assert.match(old.detail!, /can't see project/);

  const roles = find('GCP project acme-app-staging', 'deploy infra');
  assert.equal(roles.status, 'missing');
  assert.match(roles.detail!, /roles\/cloudsql\.admin/);
  assert.ok(roles.fix!.command!.includes('--role=roles/cloudsql.admin'));
  assert.ok(!roles.fix!.command!.includes('--role=roles/run.admin'), 'fix narrowed to missing roles only');
  assert.ok(roles.fix!.command!.includes('user:me@acme.dev'));

  const billing = find('GCP project acme-app-staging', 'billing account linked');
  assert.equal(billing.status, 'missing');
  assert.ok(billing.fix!.command!.includes('--billing-account=0000-AAAA'));

  assert.equal(find('GCS bucket acme-tofu-state-abc123', 'read/write').severity, 'nice', 'missing bucket is created by bootstrap');
  // Read-only: only GETs and test*Permissions POSTs.
  for (const m of methods) assert.ok(m.startsWith('GET ') || /testIamPermissions/.test(m), `unexpected call ${m}`);
  assert.ok(!JSON.stringify(reqs).includes('ya29'), 'token never ends up in output');
});
