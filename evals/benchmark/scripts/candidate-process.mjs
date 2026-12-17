import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function candidateProcess(project, scenario, role) {
  const env = { ...process.env };
  for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'NODE_TEST_CONTEXT', 'POLICY_BLOCK_ID'])
    delete env[key];
  const child = fork(
    fileURLToPath(new URL('./candidate-runtime.mjs', import.meta.url)),
    [project, scenario, role],
    {
      cwd: project,
      env,
      execArgv: [],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    },
  );
  let sequence = 0;
  let failure = null;
  let output = '';
  let finishing = false;
  let completed = false;
  let exited = null;
  let exitObserved;
  const exit = new Promise((resolve) => {
    exitObserved = resolve;
  });
  const pending = new Map();
  const fail = (error) => {
    failure ??= error;
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(failure);
    }
    pending.clear();
  };
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (bytes) => {
      output += bytes.toString();
      if (Buffer.byteLength(output) > 65536) {
        output = output.slice(-65536);
        fail(new Error('Candidate adapter output exceeded its budget'));
        child.kill('SIGKILL');
      }
    });
  child.on('error', fail);
  child.on('exit', (code, signal) => {
    exited = { code, signal };
    if (!finishing || !completed || code !== 0 || signal)
      fail(
        new Error(
          `Candidate adapter exited without complete evaluator shutdown (${signal ?? code})`,
        ),
      );
    exitObserved(exited);
  });
  child.on('message', (message) => {
    const item = pending.get(message?.id);
    if (
      !item ||
      !message ||
      message.version !== 1 ||
      message.action !== item.action ||
      typeof message.ok !== 'boolean' ||
      Object.keys(message).sort().join(',') !==
        (message.ok ? 'action,id,ok,value,version' : 'action,error,id,ok,version') ||
      (!message.ok && (typeof message.error !== 'string' || message.error.length > 8192))
    ) {
      fail(new Error('Unexpected or malformed candidate adapter message'));
      child.kill('SIGKILL');
      return;
    }
    clearTimeout(item.timer);
    pending.delete(message.id);
    if (item.action === 'finish' && message.ok && message.value === null) completed = true;
    if (message.ok) item.resolve(message.value);
    else item.reject(new Error(message.error));
  });
  const adapter = {
    call(action, input = null) {
      if (failure) return Promise.reject(failure);
      return new Promise((resolve, reject) => {
        const id = `${role}-${++sequence}`;
        const timer = setTimeout(() => {
          fail(new Error(`Candidate adapter timed out: ${action}`));
          child.kill('SIGKILL');
        }, 5000);
        pending.set(id, { action, resolve, reject, timer });
        child.send({ id, action, input }, (error) => {
          if (error) fail(error);
        });
      });
    },
    async finish() {
      if (failure) throw failure;
      finishing = true;
      try {
        await adapter.call('finish');
        const timer = setTimeout(() => {
          fail(new Error('Candidate adapter did not shut down'));
          child.kill('SIGKILL');
        }, 2000);
        try {
          await exit;
        } finally {
          clearTimeout(timer);
        }
        if (failure || !completed || exited?.code !== 0 || exited?.signal)
          throw failure ?? new Error('Candidate adapter completion is unknown');
      } catch (error) {
        child.kill('SIGKILL');
        throw error;
      }
    },
    close() {
      fail(new Error('Candidate adapter closed'));
      child.kill('SIGKILL');
    },
  };
  return adapter;
}
