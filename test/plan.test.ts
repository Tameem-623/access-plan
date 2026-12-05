import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPlan, resolveOwner } from '../src/plan.ts';
import { renderJson, renderMarkdown } from '../src/report.ts';
import { fixture } from './helpers.ts';

const SECRETS = ['FIXTURE_TFSTATE_SECRET_DO_NOT_PRINT', 'FIXTURE_ENV_SECRET_DO_NOT_PRINT', 'FIXTURE_DB_SECRET_DO_NOT_PRINT', 'FIXTURE_SSM_SECRET_DO_NOT_PRINT'];

async function offlinePlan(ownerMap?: string[]) {
  return buildPlan({
    task: 'migrate staging to new GCP projects in europe-west1',
    repos: [fixture('gcp-migration', 'acme/infra'), fixture('aws-saas', 'acme/web')],
    offline: true,
    ownerMap,
    includeSignals: true,
  });
}

test('end to end (offline): requirements, asks and report render', async () => {
  const plan = await offlinePlan();
  assert.ok(plan.requirements.length > 10);
  assert.ok(plan.asks.length >= 3);
  const md = renderMarkdown(plan);
  assert.match(md, /# Access plan/);
  assert.match(md, /GCP billing admin/);
  assert.match(md, /gcloud billing projects link acme-app-staging/);
  assert.match(md, /legacy-app-123456/);
});

test('reports never contain secret values from the repos', async () => {
  const plan = await offlinePlan();
  const out = renderMarkdown(plan) + renderJson(plan);
  for (const s of SECRETS) assert.ok(!out.includes(s), `leaked ${s}`);
});

test('--owner maps several owners to one person and one message', async () => {
  const plan = await offlinePlan(['gcp:*,dns:*=Dana']);
  const c = plan.asks.find((a) => a.to === 'Dana');
  assert.ok(c);
  assert.ok(c.owners.some((o) => o.key === 'gcp:billing'));
  assert.ok(c.owners.some((o) => o.key.startsWith('gcp:project:')));
  assert.ok(c.owners.some((o) => o.key.startsWith('dns:')));
  assert.match(c.message, /^Hi Dana!/);
  assert.equal(plan.asks.filter((a) => a.owners.some((o) => o.key === 'gcp:billing')).length, 1);
});

test('resolveOwner falls back to coarse default groups', () => {
  assert.equal(resolveOwner({ key: 'gcp:project:x', label: 'Owner of GCP project x' }), 'GCP project owner (org admin)');
  assert.equal(resolveOwner({ key: 'github:acme/infra:reviewers', label: 'Reviewer on acme/infra' }), 'Reviewers in acme (code owners / env reviewers)');
  assert.equal(resolveOwner({ key: 'gcp:billing', label: 'x' }, ['gcp:bill*=Finance']), 'Finance');
});
