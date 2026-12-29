import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

const presets = {
  fast: { model: "FLUX.2 Klein", path: "~/models/flux2-klein-4b-q4", steps: 6, guidance: 1 },
  quality: { model: "Z-Image Turbo", path: "~/models/z-image-turbo-q4", steps: 8 },
  ultra: { model: "Qwen Image 2.1 Turbo", path: "~/models/qwen-image-2.1-turbo-q4", steps: 8, guidance: 1 }
};

function directory(value, key) {
  if (typeof value !== "string" || /[\x00-\x1f]/.test(value) ||
      !(isAbsolute(value) || value.startsWith("~/"))) {
    throw new Error(`openclaw-mflux: ${key} must be an absolute path or start with ~/`);
  }
  return value.startsWith("~/") ? join(homedir(), value.slice(2)) : value;
}

// OpenClaw validates the manifest schema. Resolve operator settings once per
// registration, and keep paths and CLI options out of the model's tool schema.
export function resolveConfig(config = {}) {
  const {
    binDir = "~/.local/bin", defaultMode = "quality", width = 1024, height = 1024,
    timeoutSeconds = 600, computePrecision = "float16", mlxCacheLimitGb = 2,
    models = {}
  } = config;
  const modes = new Map();
  for (const [mode, base] of Object.entries(presets)) {
    const { path = base.path, steps = base.steps, guidance = base.guidance } = models[mode] ?? {};
    if (!Number.isSafeInteger(steps) || steps <= 0 ||
        (guidance !== undefined && (!Number.isFinite(guidance) || guidance < 0 || mode === "quality"))) {
      throw new Error(`openclaw-mflux: invalid settings for models.${mode}`);
    }
    modes.set(mode, {
      model: base.model, path: directory(path, `models.${mode}.path`), steps, guidance
    });
  }
  if (!modes.has(defaultMode) || !["float16","default"].includes(computePrecision) ||
      ![width,height,timeoutSeconds,mlxCacheLimitGb].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error("openclaw-mflux: invalid generation defaults");
  }
  return {
    binDir: directory(binDir, "binDir"), defaultMode, width, height, modes,
    timeoutSeconds, computePrecision, mlxCacheLimitGb
  };
}
