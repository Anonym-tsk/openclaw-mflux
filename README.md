# OpenClaw MFLUX

Generate images on an Apple Silicon Mac from [OpenClaw](https://github.com/openclaw/openclaw) chats. The `openclaw-mflux` plugin gives permitted agents one optional tool, `mflux_generate`. It runs [MFLUX](https://github.com/mflux-community/mflux) on the Gateway host and queues requests across agents so only one image renders at a time.

## What's new in 1.3.0

- Any named agent with access to the tool can use it. Check existing tool permissions before upgrading, especially if a profile grants plugins broadly.
- Set model directories, executable directory, generation defaults and the render timeout in OpenClaw. An empty config preserves the 1.2.2 rendering defaults.
- The tool still supplies its own instructions via `promptGuidance`. No skill or `AGENTS.md` edits are required.

## Requirements

- Apple Silicon macOS running the OpenClaw Gateway, OpenClaw 2026.12.20 or newer, and a working `/usr/bin/python3` (3.9+).
- [MFLUX](#install-mflux) with the CLI programs for your chosen modes.
- [Local model directories](#download-models-to-models) in MFLUX format. Use a build that supports the model families and [compute and cache flags](https://github.com/mflux-community/mflux/blob/main/src/mflux/models/common/README.md) below. Only the selected mode needs to be installed for a given call.

| Mode | Model | Executable | Default directory | Steps | Guidance |
| --- | --- | --- | --- | ---: | ---: |
| `fast` | FLUX.2 Klein 4B | `mflux-generate-flux2` | `~/models/flux2-klein-4b-q4` | 6 | 1.0 |
| `quality` | Z-Image Turbo | `mflux-generate-z-image-turbo` | `~/models/z-image-turbo-q4` | 8 | MFLUX default |
| `ultra` | Qwen Image 2.1 Turbo | `mflux-generate-qwen-2.1` | `~/models/qwen-image-2.1-turbo-q4` | 8 | 1.0 |

The plugin does not install weights. MFLUX and its dependencies may contact Hugging Face for metadata or missing components. Paths starting with `~/` refer to the Gateway user's home directory.

## Install MFLUX

Run these commands on the Apple Silicon Mac as the macOS user who runs the Gateway. If you already have [uv](https://docs.astral.sh/uv/getting-started/installation/), skip the Homebrew step.

```sh
brew install uv
```

[Install or update MFLUX](https://github.com/mflux-community/mflux#installation) in an isolated Python 3.12 environment. The plugin's worker continues to use `/usr/bin/python3`.

```sh
uv tool install --python 3.12 --upgrade mflux
uv tool list
uv tool dir --bin
```

The plugin looks for the executables in `~/.local/bin`. If `uv tool dir --bin` prints a different directory, set [`binDir`](#optional-configuration) to that absolute path. Check that the commands are executable in the directory reported by uv.

```sh
bin_dir="$(uv tool dir --bin)"
for cmd in mflux-generate-flux2 mflux-generate-z-image-turbo mflux-generate-qwen-2.1; do
  if [ -x "$bin_dir/$cmd" ]; then
    echo "OK $cmd"
  else
    echo "Missing $bin_dir/$cmd"
  fi
done
```

## Download models to `~/models`

Download only the modes you want to use. The three pre-quantized 4-bit models total about 20.5 GB before caches. The [Hugging Face CLI](https://huggingface.co/docs/huggingface_hub/en/guides/cli) runs through `uvx` without a separate `hf` installation. Each command downloads a complete model into the directory the plugin expects.

```sh
mkdir -p "$HOME/models"
```

**Fast** · [FLUX.2 Klein 4B](https://huggingface.co/mflux-community/flux2-klein-4b-mflux-q4) · 4.6 GB

```sh
uvx hf download mflux-community/flux2-klein-4b-mflux-q4 \
  --local-dir "$HOME/models/flux2-klein-4b-q4"
```

**Quality** (default) · [Z-Image Turbo](https://huggingface.co/mflux-community/z-image-turbo-mflux-q4) · 5.9 GB

```sh
uvx hf download mflux-community/z-image-turbo-mflux-q4 \
  --local-dir "$HOME/models/z-image-turbo-q4"
```

**Ultra** · [Qwen Image 2.1 Turbo](https://huggingface.co/mflux-community/qwen-image-2-1-turbo-mflux-q4) · 10.0 GB

```sh
uvx hf download mflux-community/qwen-image-2-1-turbo-mflux-q4 \
  --local-dir "$HOME/models/qwen-image-2.1-turbo-q4"
```

If you already have compatible weights elsewhere, set [`models.<mode>.path`](#optional-configuration) to the existing directory. If you install only one model, set `defaultMode` to that mode and request it explicitly in chat.

## Install the OpenClaw plugin

If you already installed `local-mflux`, follow the [migration steps](#migrate-from-local-mflux) first.

### Install from GitHub

With Git available on the Gateway host, [install directly from GitHub](https://docs.openclaw.ai/cli/plugins/install#git-repositories). Review the source before confirming. The plugin runs a Python worker and local MFLUX executables with the Gateway user's privileges.

```sh
openclaw plugins install git:github.com/Anonym-tsk/openclaw-mflux
openclaw plugins inspect openclaw-mflux --runtime
```

Check that `openclaw-mflux` is enabled and registers `mflux_generate`.

### Migrate from local-mflux

The plugin ID changed from `local-mflux` to `openclaw-mflux`. The [manifest](openclaw.plugin.json) lists the old ID for compatibility. Avoid running two copies that register the same tool.

1. Wait for active renders to finish. Back up your OpenClaw configuration, including any settings under `plugins.entries.local-mflux.config`.
2. Preview removal with `openclaw plugins uninstall local-mflux --dry-run`. Review the output before running `openclaw plugins uninstall local-mflux`. Uninstalling can remove the old settings.
3. [Install from GitHub](#install-from-github). Restore any custom settings under `plugins.entries.openclaw-mflux.config`. Update references to the plugin ID in your allow or deny lists. Keep existing `mflux_generate` tool permissions and model directories.
4. Run `openclaw config validate` and `openclaw plugins inspect openclaw-mflux --runtime`. New jobs use `~/Library/Logs/openclaw/openclaw-mflux.jsonl`.

### Update a Git installation

Wait for queued work to finish. Stopping the Gateway drops the in-memory queue and ends incognito chats. Follow the [OpenClaw update instructions](https://docs.openclaw.ai/cli/plugins/uninstall-and-update) for your version.

```sh
openclaw gateway stop
openclaw plugins update openclaw-mflux
openclaw gateway start
openclaw plugins inspect openclaw-mflux --runtime
```

### Install from a local checkout

For development, run `openclaw plugins install .` from the repository root.

### Allow the tool for an agent

Grant `mflux_generate` only to the intended agents. Merge this example into the existing agent entry in your OpenClaw config, preserving its other allowed tools and restrictions. Replace `studio` with your agent ID.

```json
{
  "agents": {
    "entries": {
      "studio": {
        "tools": {
          "alsoAllow": ["mflux_generate"]
        }
      }
    }
  }
}
```

The plugin requires a named agent and skips sandboxed runs, background runs and memory flushes. It does not grant shell or file access to the agent. Existing deny rules still apply. See [OpenClaw tool registration](https://docs.openclaw.ai/plugins/building-plugins#prompt-guidance) and [plugin commands](https://docs.openclaw.ai/cli/plugins).

## Try it

In a new chat, ask for **a red lighthouse in a winter storm in fast mode**. Look for one caption and one image. Try **a mountain lake in quality mode** or **a studio portrait of a violinist in ultra mode** to check the other presets.

The agent chooses the mode using the tool guidance. It should prioritize explicit requests, translate the scene to English and preserve requested lettering. The legacy tool argument `hq` maps to `quality`. If the agent omits the mode, the configured default applies.

For example, the agent can request a single render with these arguments.

```json
{
  "prompt": "A red lighthouse above a frozen bay at sunrise",
  "mode": "fast",
  "width": 1024,
  "height": 768,
  "steps": 6
}
```

## Optional configuration

Add the following settings under `plugins.entries.openclaw-mflux.config` in your OpenClaw configuration. All fields are optional. This example changes the default mode, the active render deadline, and two presets. Omitted values keep their defaults.

```json
{
  "plugins": {
    "entries": {
      "openclaw-mflux": {
        "config": {
          "binDir": "~/.local/bin",
          "defaultMode": "fast",
          "width": 1024,
          "height": 1024,
          "computePrecision": "float16",
          "mlxCacheLimitGb": 2,
          "timeoutSeconds": 900,
          "models": {
            "fast": { "steps": 5, "guidance": 1.0 },
            "ultra": { "path": "/Volumes/Models/qwen-image-2.1-turbo-q4" }
          }
        }
      }
    }
  }
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `binDir` | `~/.local/bin` | Trusted directory containing the fixed CLI names above |
| `defaultMode` | `quality` | `fast`, `quality` or `ultra` |
| `width`, `height` | 1024 each | Positive integer pixel dimensions |
| `timeoutSeconds` | 600 | Positive integer seconds of active rendering, excluding queue and lock wait |
| `computePrecision` | `float16` | Use `default` to omit the precision flag and let MFLUX choose |
| `mlxCacheLimitGb` | 2 | Positive integer GB for the MLX buffer cache. Total memory use can be higher |
| `models.<mode>.path` | See preset table | Absolute or home-relative directory for the corresponding model family |
| `models.<mode>.steps` | See preset table | Positive integer step count |
| `models.<mode>.guidance` | 1.0 | Nonnegative number for fast and ultra only |

Use absolute paths or `~/` paths for directories. Keep `binDir` under trusted administrator control. Explicit tool arguments override width, height, mode and steps for one request. The model cannot pass a custom executable, weights path, deadline or extra CLI flags. Configuring a path changes the weights directory only. Each mode keeps its own base model and CLI.

Run `openclaw config validate` after editing. Check the [manifest](openclaw.plugin.json) for the full schema.

## Delivery, queue and privacy

- The plugin saves the PNG with OpenClaw's media store. The agent copies the caption and exact `MEDIA:` line into its final reply. This requires [automatic visible replies](https://docs.openclaw.ai/reference/rich-output-protocol). A channel requiring the message tool may need a different delivery setup.
- A resend should reuse the matching successful result from the same chat. Never select the newest file in a shared directory. These instructions guide the model. Separate file and tool permissions are necessary for isolation.
- Incognito chats also save PNGs on disk. A client that shows an unprocessed response can expose the local media path. The CLI receives the prompt as a process argument. Treat generated files and chat history as private.
- A FIFO queue serializes renders within a Gateway. A file lock under `~/Library/Caches/mflux-image-gen/` also prevents concurrent plugin renders across processes for that user. Independent terminal runs do not participate. OpenClaw may enforce a shorter overall deadline.
- Progress updates include queue position, model and elapsed time. Step counts depend on MFLUX progress output and client support. Captions, status messages and errors are in English.
- The plugin writes timing and job metadata to `~/Library/Logs/openclaw/openclaw-mflux.jsonl`. A `saved` event confirms storage only. For delivery errors compare the tool result with the final reply and Gateway logs. The plugin log excludes prompts, image contents and file paths.
- If the tool is available but instructions are missing, check Gateway logs for `tool promptGuidance blocked`. OpenClaw can disable prompt modifications by policy.

## Offline tests

Run from the repository root with Node.js 24+ and Python 3.9+. The tests use a stub SDK, simulated MFLUX commands, and temporary directories. They need no model weights, Gateway credentials or GPU.

```sh
node tests/registration.mjs
node tests/config.mjs
node tests/delivery.mjs
/usr/bin/python3 -B tests/worker.py
node tests/queue.mjs
```

## License

[Apache License 2.0](LICENSE)
