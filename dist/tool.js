import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { resolveConfig } from "./config.js";
import { record, enqueue } from "./queue.js";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, normalize as normalizePath } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./render.py", import.meta.url));
const HEADER = Buffer.from("89504e470d0a1a0a", "hex");
const END = Buffer.from("0000000049454e44ae426082", "hex");
const messages = new Map([
  [2, "Check the prompt, mode, image dimensions and step count."],
  [5, "The MFLUX executable or model for this mode is unavailable on the Gateway host."],
  [7, "MFLUX could not generate the image. Check the settings and available memory."],
  [9, "Not enough memory to generate the image."],
  ["storage", "Could not save the PNG in OpenClaw."],
  ["worker", "Could not start the local image generator."],
  [130, "Image generation canceled."],
  [8, "MFLUX did not return a complete PNG."]
]);

const allowed = ctx => typeof ctx?.agentId === "string" && ctx.agentId.trim().length > 0 &&
  !ctx.sandboxed && !ctx.backgroundRun && !ctx.memoryFlush;

function fail(text) {
  return {content: [{type: "text", text}], details: {ok: false}};
}

// Only the path returned by this invocation's saveMediaBuffer can enter the reply.
function mediaLine(path) {
  if (typeof path !== "string" || !isAbsolute(path) || normalizePath(path) !== path ||
      /[\x00-\x1f\x7f"\\\u2028\u2029]/u.test(path) ||
      !/\/tool-image-generation\/[A-Za-z0-9_-]+\.png$/u.test(path)) {
    throw new Error("Invalid saved PNG path");
  }
  return "MEDIA:" + (/\s/u.test(path) ? '"' + path + '"' : path);
}

function normalize(input, config) {
  if (!input || typeof input.prompt !== "string" ||
      Object.keys(input).some(k => !["prompt","mode","width","height","steps"].includes(k))) return null;
  const {mode: requested=config.defaultMode, width=config.width, height=config.height} = input;
  const mode = requested === "hq" ? "quality" : requested;
  const preset = config.modes.get(mode);
  if (!preset) return null;
  const {steps=preset.steps} = input;
  const prompt = input.prompt.trim();
  if (!prompt || prompt.includes("\0") ||
      ![width,height,steps].every(n => Number.isSafeInteger(n) && n > 0)) return null;
  return {
    prompt, mode, width, height, steps,
    binDir: config.binDir, modelPath: preset.path, guidance: preset.guidance,
    timeoutSeconds: config.timeoutSeconds, computePrecision: config.computePrecision,
    mlxCacheLimitGb: config.mlxCacheLimitGb
  };
}

function render(request, signal, notify) {
  const home = homedir();
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/python3", ["-I", "-B", SCRIPT], {
      shell: false, cwd: home, stdio: ["pipe", "pipe", "pipe"],
      env: {
        HOME: home, PATH: "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        HF_HUB_DISABLE_TELEMETRY: "1",
        PYTHONUTF8: "1", PYTHONUNBUFFERED: "1", TQDM_MININTERVAL: "0", TQDM_MINITERS: "1"
      }
    });
    let error;
    const chunks = [];
    child.once("error", err => { error = err; });
    child.stdin.on("error", () => {});
    child.stdout.on("data", data => chunks.push(data));
    const events = createInterface({input: child.stderr});
    events.on("line", line => {
      if (line.length > 200) return;
      try { notify(JSON.parse(line)); } catch { /* Never forward raw diagnostics. */ }
    });
    const stop = () => child.kill("SIGTERM");
    signal?.addEventListener("abort", stop, {once:true});
    child.once("close", code => {
      signal?.removeEventListener("abort", stop);
      if (error || code !== 0) return reject(error || Object.assign(new Error("worker"), {code}));
      try { resolve(Buffer.concat(chunks)); } catch (e) { reject(e); }
    });
    if (signal?.aborted) stop();
    else child.stdin.end(JSON.stringify(request), "utf8");
  });
}

export function createMfluxTool(ctx, save, {config = resolveConfig(), run = render, log = record} = {}) {
  if (!allowed(ctx)) return null;
  const steps = Array.from(config.modes, ([mode, preset]) => mode + " " + preset.steps).join(", ");
  return {
    name: "mflux_generate", label: "OpenClaw MFLUX",
    description: "Generate one local image per call. Follow the user's mode. Write the scene in English. Omit size and steps unless requested. On success copy the two returned lines verbatim into your final answer, including MEDIA: on its own line. No code fences, extra tools, file searches or retries. On failure report the error only.",
    catalogMode: "direct-only",
    parameters: {
      type:"object", additionalProperties:false, required:["prompt"],
      properties:{
        prompt:{type:"string", minLength:1, description:"Image description. Keep requested lettering verbatim."},
        mode:{type:"string", enum:[...config.modes.keys(),"hq"], description:`fast = FLUX.2 Klein for quick drafts, cartoons and illustrations. ultra = Qwen Image 2.1 Turbo for people, portraits, complex compositions or maximum detail. quality = Z-Image Turbo for landscapes, everyday photos and other requests. hq is an alias for quality. Default: ${config.defaultMode}.`},
        width:{type:"integer", minimum:1, description:`Width in pixels, default ${config.width}`},
        height:{type:"integer", minimum:1, description:`Height in pixels, default ${config.height}`},
        steps:{type:"integer", minimum:1, description:`Sampling steps, defaults: ${steps}.`}
      }
    },
    async execute(callId, params, signal, onUpdate) {
      const job = normalize(params, config);
      if (!job) return fail(messages.get(2));
      function check() {
        signal?.throwIfAborted?.();
        ctx.assertInvocationCurrent?.();
        if (!allowed(ctx)) throw new Error("Inactive MFLUX invocation");
      }
      check();
      const {model} = config.modes.get(job.mode);
      const fields = {job: randomUUID(), agent:ctx.agentId, mode:job.mode, model,
        width:job.width, height:job.height, steps:job.steps};
      const began = performance.now();
      let activeAt, elapsedMs, step=0, queueAhead, timer, closed=false, lastText;
      const duration = () => elapsedMs ?? (activeAt == null ? 0 : Math.round(performance.now()-activeAt));
      const seconds = ms => (ms/1000).toFixed(1) + " s";
      function note(event, extra={}) {
        log({...fields, event, waitMs:Math.round((activeAt ?? performance.now())-began),
          renderMs: duration(), step, ...extra});
      }
      function status(text) {
        if (closed || !onUpdate || signal?.aborted || lastText === text) return;
        lastText=text;
        try {
          Promise.resolve(onUpdate({content:[], progress:{
            id:"mflux_generate:" + callId, visibility:"channel", privacy:"public", text
          }})).catch(() => {});
        } catch { /* Losing a preview must not cancel an image. */ }
      }
      function waiting(ahead) {
        if (queueAhead === ahead) return;
        queueAhead=ahead;
        note("queued", {ahead});
        status("⏳ " + model + " · Queue position " + (ahead+1) + " · " + ahead + " ahead");
      }
      function refresh() {
        const label = step === job.steps ? "Finalizing" : "Generating";
        const count = step ? " · " + step + "/" + job.steps : "";
        status("🎨 " + model + count + " · " + label + " · " + Math.floor(duration()/1000) + " s");
      }
      function notify(data) {
        if (closed || !data || signal?.aborted) return;
        if (data.event === "waiting") {
          note("lock_wait");
          status("⏳ " + model + " · Waiting for MFLUX to become available");
        } else if (data.event === "started" && activeAt == null) {
          activeAt = performance.now();
          note("started");
          refresh();
          timer=setInterval(refresh, 15000);
          timer.unref?.();
        } else if (data.event === "step" && activeAt != null && Number.isInteger(data.current)
            && data.current > step && data.current <= job.steps) {
          step = data.current;
          note("step");
          refresh();
        } else if (data.event === "finished" && Number.isSafeInteger(data.elapsedMs) && data.elapsedMs >= 0) {
          elapsedMs = data.elapsedMs;
          clearInterval(timer);
        }
      }
      let phase="generation";
      try {
        const bytes=await enqueue(async () => {
          check();
          status("🎨 Starting " + model);
          try { return await run(job, signal, notify); }
          finally {
            clearInterval(timer);
            if (activeAt != null) elapsedMs ??= duration();
          }
        }, waiting, signal);
        check();
        if (!Buffer.isBuffer(bytes) || bytes.length < 57 || !bytes.subarray(0,8).equals(HEADER) ||
            !bytes.subarray(-12).equals(END)) throw Object.assign(new Error("PNG"), {code:8});
        phase="storage";
        status("📎 Saving image");
        const image=await save(bytes, "image/png", "tool-image-generation", bytes.length,
          undefined, undefined, {assertCommitAllowed: check});
        check();
        const text="✅ " + model + " · Generated in " + seconds(duration()) + "\n" + mediaLine(image?.path);
        note("saved");
        return {
          content: [{type:"text", text}],
          details: {ok:true, mode:job.mode, renderMs:duration(),
            waitMs:Math.round((activeAt ?? began)-began)}
        };
      } catch (e) {
        if (signal?.aborted || e?.name === "AbortError" || e?.code === 130) {
          note("cancelled");
          check();
          return fail(messages.get(130));
        }
        let code = e?.code;
        if (phase === "storage") code = "storage";
        else if (code !== 124 && !messages.has(code)) code = "worker";
        note(code === 124 ? "timeout" : "error", {code});
        check();
        const reason = code === 124
          ? `MFLUX timed out after ${config.timeoutSeconds} s of active rendering.`
          : messages.get(code);
        const response = fail(model + " · " + reason);
        if (code === 124) Object.assign(response.details, {timedOut:true, timeoutMs:config.timeoutSeconds * 1000});
        return response;
      } finally {
        closed=true;
        clearInterval(timer);
      }
    }
  };
}
