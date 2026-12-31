import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

if (!isMainThread) {
  const native = createRequire(import.meta.url)(workerData);
  parentPort.on("message", ({ id, args }) => {
    try {
      const value = args.length ? native.dispatch(...args) : native.start();
      parentPort.postMessage({ id, value });
    } catch (error) {
      parentPort.postMessage({ id, error: error.message });
    }
  });
}

export function embeddedRuntime(context, directory, python) {
  execFileSync(
    python,
    ["-B", "tests/contracts/embed/compile.py", directory, process.execPath],
    { timeout: 60000 },
  );
  const thread = new Worker(new URL(import.meta.url), {
    workerData: join(directory, "register.node"),
  });
  context.after(() => thread.terminate());
  const pending = new Map();
  let sequence = 0;
  let stopped;
  function stop(error) {
    stopped = error;
    for (const call of pending.values()) call.reject(error);
    pending.clear();
  }
  thread.on("error", stop);
  thread.on("exit", () => stop(new Error("CPython worker exited")));
  thread.on("message", ({ id, value, error }) => {
    const call = pending.get(id);
    pending.delete(id);
    if (error) call.reject(new Error(error));
    else call.resolve(value);
  });
  function call(...args) {
    if (stopped) return Promise.reject(stopped);
    const id = ++sequence;
    const reply = Promise.withResolvers();
    pending.set(id, reply);
    thread.postMessage({ id, args });
    return reply.promise;
  }
  return { start: () => call(), dispatch: (body, key) => call(body, key) };
}
