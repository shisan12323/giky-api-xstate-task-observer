# Review an existing Giky API task with XState

A small XState v5 observer for an operations panel that checks whether an existing [Giky API](https://gikyapi.com/) media job is ready for review. It is useful when a producer reopens a panel after closing their session or presses refresh twice.

`createTaskObserver` starts idle. Send `{type: 'CHECK'}` to fetch one known task ID with GET. Repeated events while that read is in flight do not start another read. Queued, submitting and running return to a waiting state. Succeeded, failed and needs-review stop the observer so the panel can present the result for a human decision. Access and rate-limit responses also stop the observer.

Use Node.js 22 or newer, install dependencies with `npm ci`, and run `npm test` for the local assertions. The tests simulate a running task, a restored observer, a later succeeded task, denied and rate-limited access, and a response that belongs to the wrong task.

For an application integration, supply a valid existing task UUID, a stable private account scope of at least 16 characters, and your own authorized Giky API key. Subscribe to `actor` and save a `checkpoint()` only while it is idle or finished. To resume, supply the checkpoint to `createTaskObserver` with the same scope and task ID. The checkpoint stores only the state, visible status and a binding hash. Keep it in your application's private storage. It contains no API key, task ID or result URLs. Loading it does not resume an in-flight call. Press refresh explicitly to read again.

The code consumes the documented [Giky API task contracts](https://gikyapi.com/docs/). Real read access requires a caller-owned key. This sample uses fixtures for verification. It does not create or cancel tasks, fetch media output or call a model. Usage charges for separate generation requests are governed by the service.
