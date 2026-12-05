import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aws } from '../src/providers/aws.ts';
import { apexOf, dns } from '../src/providers/dns.ts';
import { saasProviders } from '../src/providers/saas.ts';
import { parseTask } from '../src/task.ts';
import { fixture } from './helpers.ts';

test('AWS: accounts, roles, regions, terraform services, SSM and Secrets Manager names', () => {
  const repo = fixture('aws-saas');
  const signals = aws.scan(repo);
  assert.ok(signals.some((s) => s.kind === 'role' && s.value === 'arn:aws:iam::111122223333:role/gh-deployer'));
  assert.ok(signals.some((s) => s.kind === 'region' && s.value === 'me-south-1'));
  assert.ok(signals.some((s) => s.kind === 'ssm' && s.value === '/acme/prod/DATABASE_URL'));
  assert.ok(signals.some((s) => s.kind === 'secretsmanager' && s.value === 'acme/prod/stripe'));
  const reqs = aws.plan({ task: parseTask('set up prod on AWS'), repos: [repo], signals });
  const deploy = reqs.find((r) => r.resource === 'AWS account 111122223333');
  assert.ok(deploy);
  assert.deepEqual(new Set(deploy.data!.actions as string[]), new Set(['s3:*', 'lambda:*', 'ssm:*']));
  assert.ok(reqs.some((r) => r.permission === 'sts:AssumeRole'));
});

test('SaaS providers detect themselves from config files and env var names', () => {
  const repo = fixture('aws-saas');
  const found = saasProviders.filter((p) => p.scan(repo).length > 0).map((p) => p.id).sort();
  assert.deepEqual(found, ['cloudflare', 'docker', 'doppler', 'npm', 'posthog', 'sentry', 'supabase', 'vercel']);
  const vercel = saasProviders.find((p) => p.id === 'vercel')!;
  const reqs = vercel.plan({ task: parseTask('deploy to vercel'), repos: [repo], signals: vercel.scan(repo) });
  assert.equal(reqs[0].severity, 'blocker', 'named in the task -> blocker');
  assert.match(reqs[0].resource, /prj_abc123/);
});

test('DNS: groups hostnames by apex and only asks on cutover tasks', () => {
  assert.equal(apexOf('app.staging.acme.example.com'), 'example.com');
  assert.equal(apexOf('www.acme.co.uk'), 'acme.co.uk');
  const repo = fixture('gcp-migration');
  const signals = dns.scan(repo);
  assert.equal(dns.plan({ task: parseTask('migrate staging'), repos: [repo], signals }).length, 1);
  assert.equal(dns.plan({ task: parseTask('add a cloud run service'), repos: [repo], signals }).length, 0);
});
