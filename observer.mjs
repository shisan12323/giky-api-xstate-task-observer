import { createHash } from 'node:crypto';
import { assign, createActor, fromPromise, setup } from 'xstate';

const TASK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVE = new Set(['queued', 'submitting', 'running']);
const FINISHED = new Set(['succeeded', 'failed', 'needs_review']);
const HARD_STOP = new Set([401, 403, 404, 410, 429]);
const PERSISTABLE = new Set(['waiting', 'interrupted', 'finished', 'blocked']);

function restore(checkpoint, scopeHash) {
  if (!checkpoint) return undefined;
  const { value, context } = checkpoint.snapshot ?? {};
  if (checkpoint.version !== 1 || checkpoint.scopeHash !== scopeHash || !PERSISTABLE.has(value)) {
    throw new TypeError('Checkpoint does not match this account, task or supported state.');
  }
  const { status, httpStatus } = context ?? {};
  const valid = {
    waiting: (status === null || ACTIVE.has(status)) && httpStatus === null,
    interrupted: status === null && (httpStatus === null || (Number.isInteger(httpStatus) && httpStatus >= 300 && httpStatus <= 599)),
    finished: FINISHED.has(status) && httpStatus === null,
    blocked: status === null && HARD_STOP.has(httpStatus),
  }[value];
  if (!valid) throw new TypeError('Checkpoint contains an invalid status.');
  return {
    value, context: { status, httpStatus }, status: value === 'finished' || value === 'blocked' ? 'done' : 'active',
    children: {}, historyValue: {},
  };
}

export function createTaskObserver({ taskId, scope, apiKey, fetchTask = fetch, checkpoint }) {
  if (typeof taskId !== 'string' || !TASK_ID.test(taskId)) throw new TypeError('Invalid existing task ID.');
  if (typeof scope !== 'string' || scope.length < 16) throw new TypeError('Supply a stable private account scope.');
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new TypeError('Supply an authorized Giky API key.');
  const scopeHash = createHash('sha256').update(JSON.stringify([scope, taskId])).digest('hex');
  const restored = restore(checkpoint, scopeHash);

  const machine = setup({
    actors: {
      getTask: fromPromise(async ({ signal }) => {
        const response = await fetchTask('https://gikyapi.com/v1/tasks/' + encodeURIComponent(taskId), {
          method: 'GET', redirect: 'error',
          headers: { Accept: 'application/json', Authorization: 'Bearer ' + apiKey },
          signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
        });
        if (HARD_STOP.has(response.status)) return { kind: 'blocked', httpStatus: response.status };
        if (!response.ok) return { kind: 'interrupted', httpStatus: response.status };
        const task = await response.json();
        if (task?.id !== taskId || (!ACTIVE.has(task.status) && !FINISHED.has(task.status))) {
          return { kind: 'interrupted', httpStatus: null };
        }
        return { kind: FINISHED.has(task.status) ? 'finished' : 'waiting', status: task.status };
      }),
    },
    guards: {
      blocked: ({ event }) => event.output.kind === 'blocked',
      finished: ({ event }) => event.output.kind === 'finished',
      interrupted: ({ event }) => event.output.kind === 'interrupted',
    },
    actions: {
      remember: assign(({ event }) => ({
        status: event.output.status ?? null,
        httpStatus: event.output.httpStatus ?? null,
      })),
      unavailable: assign({ status: null, httpStatus: null }),
    },
  }).createMachine({
    id: 'giky-existing-task-observer',
    initial: 'waiting',
    context: { status: null, httpStatus: null },
    states: {
      waiting: { on: { CHECK: 'reading' } },
      interrupted: { on: { CHECK: 'reading' } },
      reading: {
        invoke: {
          src: 'getTask',
          onDone: [
            { guard: 'blocked', target: 'blocked', actions: 'remember' },
            { guard: 'finished', target: 'finished', actions: 'remember' },
            { guard: 'interrupted', target: 'interrupted', actions: 'remember' },
            { target: 'waiting', actions: 'remember' },
          ],
          onError: { target: 'interrupted', actions: 'unavailable' },
        },
      },
      blocked: { type: 'final' },
      finished: { type: 'final' },
    },
  });

  const actor = createActor(machine, { snapshot: restored }).start();
  return {
    actor,
    checkpoint() {
      const snapshot = actor.getPersistedSnapshot();
      if (!PERSISTABLE.has(snapshot.value)) throw new Error('Wait for the status read before taking a checkpoint.');
      return JSON.parse(JSON.stringify({ version: 1, scopeHash, snapshot }));
    },
  };
}
