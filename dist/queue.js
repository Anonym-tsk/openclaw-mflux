import { homedir } from "node:os";
import { join } from "node:path";
import { appendFile, mkdir } from "node:fs/promises";

// Shared across all tool factories in this Gateway. Python also serializes
// independent processes on generation.lock, including old skill v2 calls.
const key = Symbol.for("openclaw-mflux.fifo.v1");
const queue = globalThis[key] ??= {active:false, pending:[]};
let writes=Promise.resolve();
let warned=false;

export function record(fields) {
  const dir=join(homedir(), "Library", "Logs", "openclaw");
  const line=JSON.stringify({time:new Date().toISOString(), ...fields}) + "\n";
  writes=writes.then(async () => {
    await mkdir(dir,{recursive:true, mode:0o700});
    await appendFile(join(dir,"openclaw-mflux.jsonl"),line,{mode:0o600});
  }).catch(() => {
    if (!warned) console.warn("[openclaw-mflux] Job log is not writable.");
    warned=true;
  });
  return writes;
}

function positions() {
  queue.pending.forEach((item, i) => item.waiting(i + (queue.active ? 1 : 0)));
}

function next() {
  if (queue.active) return;
  const item=queue.pending.shift();
  if (!item) return;
  item.signal?.removeEventListener("abort", item.cancel);
  queue.active=true;
  positions();
  Promise.resolve().then(item.work).then(item.resolve,item.reject).finally(() => {
    queue.active=false;
    next();
  });
}

export function enqueue(work, waiting, signal) {
  return new Promise((resolve,reject) => {
    signal?.throwIfAborted?.();
    const item={work,waiting,signal,resolve,reject};
    item.cancel=() => {
      const index=queue.pending.indexOf(item);
      if (index < 0) return;
      queue.pending.splice(index,1);
      reject(signal.reason ?? new Error("Cancelled"));
      positions();
    };
    signal?.addEventListener("abort",item.cancel,{once:true});
    queue.pending.push(item);
    if (queue.active) positions();
    else next();
  });
}
