import assert from 'node:assert/strict';
import test from 'node:test';
import { waitFor } from 'xstate';
import { createTaskObserver } from './observer.mjs';

const taskId = 'd20197de-a6de-4a37-a74c-d9a2825c16ae';
const scope = 'synthetic-account-2129';
const apiKey = 'fixture-value-only';
const fixtureConfig = { taskId, scope, apiKey };
const check = { type: 'CHECK' };
const body = status => Response.json({ id: taskId, status, outputs: ['https://invalid.example/private-fixture-link'] });

test('deduplicates concurrent checks, restores idle, then reads the same task explicitly', async () => {
  let count = 0;
  let finish;
  const first = createTaskObserver({
    ...fixtureConfig, fetchTask(url, request) {
      count++;
      assert.equal(url, 'https://gikyapi.com/v1/tasks/' + taskId);
      assert.equal(request.method, 'GET');
      assert.equal(request.redirect, 'error');
      assert.equal(request.headers.Authorization, 'Bearer fixture-value-only');
      return new Promise(resolve => { finish = resolve; });
    },
  });
  first.actor.send(check);
  first.actor.send(check);
  assert.equal(count, 1);
  assert.throws(() => first.checkpoint(), /Wait for/);
  finish(body('running'));
  await waitFor(first.actor, snapshot => snapshot.value === 'waiting');
  const data = first.checkpoint();
  for (const forbidden of [taskId, apiKey, scope, 'private-fixture-link']) {
    assert.equal(JSON.stringify(data).includes(forbidden), false);
  }
  first.actor.stop();
  const restored = createTaskObserver({ ...fixtureConfig, checkpoint: data, fetchTask() { count++; return body('succeeded'); } });
  assert.equal(restored.actor.getSnapshot().context.status, 'running');
  assert.equal(count, 1);
  restored.actor.send(check);
  await waitFor(restored.actor, snapshot => snapshot.value === 'finished');
  assert.equal(restored.actor.getSnapshot().context.status, 'succeeded');
  restored.actor.send(check);
  assert.equal(count, 2);
  assert.throws(() => createTaskObserver({ ...fixtureConfig, scope: 'different-account-scope', checkpoint: data }), /does not match/);
});

test('permission denials, missing tasks and rate limits stop the observer', async () => {
  for (const status of [401, 403, 404, 410, 429]) {
    let count = 0;
    const observation = createTaskObserver({
      ...fixtureConfig, fetchTask() { count++; return new Response(null, { status }); },
    });
    observation.actor.send(check);
    await waitFor(observation.actor, snapshot => snapshot.value === 'blocked');
    assert.equal(observation.actor.getSnapshot().context.httpStatus, status);
    observation.actor.send(check);
    assert.equal(count, 1);
  }
});

test('a mismatched task or unexpected status requires a separate manual decision', async () => {
  let count = 0;
  const observation = createTaskObserver({
    ...fixtureConfig,
    fetchTask() {
      count++;
      return Response.json({ id: 'wrong task', status: 'succeeded' });
    },
  });
  observation.actor.send(check);
  await waitFor(observation.actor, snapshot => snapshot.value === 'interrupted');
  assert.equal(observation.actor.getSnapshot().context.status, null);
  assert.equal(count, 1);
  observation.actor.stop();
});
