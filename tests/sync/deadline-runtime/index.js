// Test-only router, never deployed. Runs the unchanged sync in the same Edge Runtime image.
// Only this router accepts deadline/worker-lifetime headers; the production function does not.
const { Deno, EdgeRuntime } = globalThis;
Deno.serve(async (request) => {
  if (new URL(request.url).pathname === '/health') return new Response('ok');
  const env = Deno.env.toObject();
  const deadline = request.headers.get('x-test-deadline');
  if (deadline !== null) env.SYNC_TEST_RUN_DEADLINE_MS = deadline;
  else delete env.SYNC_TEST_RUN_DEADLINE_MS;
  try {
    const worker = await EdgeRuntime.userWorkers.create({
      servicePath: '/functions/sync',
      maybeEntrypoint: 'file:///functions/sync/index.ts',
      memoryLimitMb: 256,
      workerTimeoutMs: Number(request.headers.get('x-test-worker-ms') ?? 150000),
      noModuleCache: true,
      forceCreate: true,
      envVars: Object.entries(env),
    });
    return await worker.fetch(request);
  } catch (error) {
    console.error('test router: the sync worker failed:', String(error?.stack ?? error));
    return new Response('test worker stopped', { status: 503 });
  }
});
