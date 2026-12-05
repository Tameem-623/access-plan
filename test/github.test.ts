import assert from 'node:assert/strict';
import { test } from 'node:test';
import { github } from '../src/providers/github.ts';
import { parseTask } from '../src/task.ts';
import { fixture, json, mockExec } from './helpers.ts';

const SLUG = 'acme/infra';

function setup() {
  const repo = fixture('gcp-migration', SLUG);
  const signals = github.scan(repo);
  const task = parseTask('migrate staging to new GCP projects in europe-west1');
  return { repo, signals, task, reqs: github.plan({ task, repos: [repo], signals }) };
}

test('scans environments, secrets, variables and CODEOWNERS', () => {
  const { signals } = setup();
  const kinds = (k: string) => signals.filter((s) => s.kind === k).map((s) => s.value);
  assert.deepEqual(kinds('environment'), ['Staging']);
  assert.deepEqual(kinds('actions-secret'), ['SLACK_WEBHOOK'], 'GITHUB_TOKEN is built in');
  assert.deepEqual(new Set(kinds('actions-variable')), new Set(['STAGING_READY', 'GCP_WIF_PROVIDER']));
  assert.deepEqual(new Set(kinds('codeowner')), new Set(['alice', 'bob']));
});

test('plans write, merge gate, environment, variables and secrets', () => {
  const { reqs } = setup();
  const by = (p: string) => reqs.find((r) => r.permission.startsWith(p));
  assert.equal(by('write')?.severity, 'blocker');
  assert.ok(by('merge to default branch'));
  assert.ok(by('deploy (pass environment protection)'));
  const vars = by('set/update repository variables');
  assert.ok(vars?.fix?.command?.includes('gh variable set STAGING_READY --repo acme/infra --body true'));
  assert.equal(by('secrets exist')?.severity, 'nice');
  assert.match(by('write')!.owner.hint!, /@alice @bob/);
});

test('check: read-only repo with forking disabled is a blocker; required review blocks merge', async () => {
  const { reqs, signals, task, repo } = setup();
  const exec = mockExec([
    ['gh api user/memberships', { ok: false, stderr: 'HTTP 404' }],
    [/gh api -H \S+ \S+ repos\/acme\/infra$/, { stdout: json({ permissions: { pull: true, push: false, admin: false }, allow_forking: false }) }],
    [/rules\/branches\/main$/, { stdout: json([{ type: 'pull_request', parameters: { required_approving_review_count: 1 } }]) }],
    [/branches\/main\/protection$/, { ok: false, stderr: 'gh: Not Found (HTTP 404)' }],
    [/environments$/, { stdout: json({ environments: [{ name: 'Staging', protection_rules: [{ type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { login: 'alice' } }] }] }] }) }],
    [/actions\/variables/, { ok: false, stderr: 'HTTP 403' }],
    [/actions\/secrets/, { ok: false, stderr: 'HTTP 403' }],
  ]);
  await github.check!(reqs, { task, repos: [repo], signals, exec, identity: { github: 'contractor' }, options: {}, log: () => {} });
  const by = (p: string) => reqs.find((r) => r.permission.startsWith(p))!;
  assert.equal(by('write').status, 'missing');
  assert.equal(by('write').severity, 'blocker');
  assert.match(by('write').detail!, /forking is disabled/);
  assert.ok(by('write').fix!.command!.includes('collaborators/contractor'), 'placeholder replaced with login');
  assert.equal(by('merge').status, 'missing');
  assert.match(by('merge').detail!, /1 approving review/);
  assert.equal(by('deploy').status, 'missing');
  assert.match(by('deploy').detail!, /alice/);
  assert.equal(by('set/update').status, 'missing');
  assert.equal(by('secrets exist').status, 'unknown');
});

test('check: admin with no rules has everything', async () => {
  const { reqs, signals, task, repo } = setup();
  const exec = mockExec([
    ['gh api user/memberships', { stdout: json({ role: 'admin', state: 'active' }) }],
    [/repos\/acme\/infra$/, { stdout: json({ permissions: { pull: true, push: true, admin: true }, allow_forking: true }) }],
    [/rules\/branches\/main$/, { stdout: '[]' }],
    [/branches\/main\/protection$/, { ok: false, stderr: 'Branch not protected (HTTP 404)' }],
    [/environments$/, { stdout: json({ environments: [{ name: 'Staging', protection_rules: [] }] }) }],
    [/actions\/variables/, { stdout: json({ variables: [{ name: 'STAGING_READY' }, { name: 'GCP_WIF_PROVIDER' }] }) }],
    [/actions\/secrets/, { stdout: json({ secrets: [{ name: 'SLACK_WEBHOOK' }] }) }],
  ]);
  await github.check!(reqs, { task, repos: [repo], signals, exec, identity: { github: 'owner' }, options: {}, log: () => {} });
  for (const r of reqs) assert.equal(r.status, 'have', `${r.permission}: ${r.detail}`);
});
