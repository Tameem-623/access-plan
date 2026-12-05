import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTask } from '../src/task.ts';

test('parses a GCP migration task', () => {
  const t = parseTask('migrate staging and main site to new GCP projects in europe-west1 in org acme.example');
  assert.ok(t.actions.includes('migrate'));
  assert.ok(t.actions.includes('secrets'), 'migration implies secrets');
  assert.ok(t.actions.includes('database'), 'migration implies data');
  assert.deepEqual(t.regions, ['europe-west1']);
  assert.deepEqual(t.envs, ['staging']);
  assert.deepEqual(t.orgs, ['acme.example']);
  assert.ok(t.systems.includes('gcp'));
  assert.equal(t.newInfra, true);
});

test('parses AWS regions and production', () => {
  const t = parseTask('Set up prod for app Y on AWS in us-east-1 and deploy it');
  assert.deepEqual(t.regions, ['us-east-1']);
  assert.deepEqual(t.envs, ['production']);
  assert.ok(t.actions.includes('create') && t.actions.includes('deploy'));
  assert.ok(t.systems.includes('aws'));
});

test('read-only task has no changing actions', () => {
  const t = parseTask('audit who can access the billing dashboards');
  assert.deepEqual(t.actions, ['read']);
});
