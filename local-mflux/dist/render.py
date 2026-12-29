"""Single PNG worker for both agents. Only JSON on stdin and PNG on stdout."""
import fcntl
import json
import os
from pathlib import Path
import signal
import subprocess
import re
import selectors
import time
import sys
import tempfile

HOME = Path.home()
CACHE = HOME / "Library/Caches/mflux-image-gen"
PRESETS = {
    "fast": ("mflux-generate-flux2", "flux2-klein-4b", ["--guidance", "1.0"]),
    "quality": ("mflux-generate-z-image-turbo", "z-image-turbo", []),
    "ultra": ("mflux-generate-qwen-2.1", "qwen-image-2.1-turbo", ["--guidance", "1.0"]),
}


def arguments(job, output):
    if not isinstance(job, dict) or set(job) != {"prompt", "mode", "width", "height", "steps"}:
        raise ValueError()
    prompt = job["prompt"]
    if not isinstance(prompt, str) or not prompt.strip() or "\0" in prompt:
        raise ValueError()
    if any(type(job[k]) is not int or job[k] <= 0 for k in ("width", "height", "steps")):
        raise ValueError()
    cli, base, extra = PRESETS[job["mode"]]
    return [str(HOME / ".local/bin" / cli), "--model", str(HOME / "models" / (base + "-q4")),
            "--base-model", base, "--compute-precision", "float16", "--mlx-cache-limit-gb", "2",
            "--prompt=" + prompt, "--steps", str(job["steps"]),
            *extra, "--width", str(job["width"]), "--height", str(job["height"]),
            "--output", str(output)]


TIMEOUT = 600
CANCELLED = False
# Match tqdm's count column only. Keep the requested denominator and never
# echo raw output: some MFLUX versions print a prompt and local file names.
BAR = re.compile(rb"(\d{1,3})%\s*\|[^|\r\n]*\|\s*(\d+)\s*/\s*(\d+)\s*\[")
ANSI = re.compile(rb"\x1b\[[0-9;?]*[a-zA-Z]")


def event(kind, **values):
    print(json.dumps(dict(event=kind, **values)), file=sys.stderr, flush=True)


class Progress:
    def __init__(self, total):
        self.total = total
        self.step = 0
        self.buf = b""
        self.memory_error = False

    def feed(self, chunk):
        self.buf += chunk
        lines = re.split(rb"[\r\n]", self.buf)
        self.buf = lines.pop()[-4096:]
        # A tqdm update normally starts with CR and has no trailing newline.
        # Read a complete count now, without waiting for the following step.
        if self.buf:
            lines.append(self.buf)
        for line in lines:
            line = ANSI.sub(b"", line[-4096:])
            lower = line.lower()
            if any(k in lower for k in (b"out of memory", b"metal oom", b"failed to allocate",
                                        b"insufficient memory")):
                self.memory_error = True
            if any(k in lower for k in (b"fetching", b"download", b"loading", b"shards", b"files/s")):
                continue
            match = BAR.search(line)
            if match and len(match[2]) < 20 and len(match[3]) < 20:
                percent, current, total = map(int, match.groups())
                if (total == self.total and self.step < current <= total
                        and abs(100 * current / total - percent) <= 1):
                    self.step = current
                    event("step", current=current)


def terminate(child):
    if child.poll() is not None:
        return
    try:
        os.killpg(child.pid, signal.SIGTERM)
        child.wait(timeout=5)
    except ProcessLookupError:
        child.wait()
    except subprocess.TimeoutExpired:
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        child.wait()


def monitor(child, progress, start):
    # Both streams share a pipe. Drain without blocking deadline/cancel checks.
    pipe = child.stdout
    os.set_blocking(pipe.fileno(), False)
    with selectors.DefaultSelector() as selector:
        selector.register(pipe, selectors.EVENT_READ)
        while True:
            if CANCELLED:
                return 130
            left = TIMEOUT - (time.monotonic() - start)
            if left <= 0:
                return 124
            for key, _ in selector.select(min(0.25, left)):
                try:
                    data = os.read(key.fd, 65536)
                except BlockingIOError:
                    continue
                if data:
                    progress.feed(data)
                else:
                    selector.unregister(pipe)
            status = child.poll()
            if status is not None:
                while True:
                    try:
                        data = os.read(pipe.fileno(), 65536)
                    except BlockingIOError:
                        break
                    if not data:
                        break
                    progress.feed(data)
                progress.feed(b"\n")
                if status:
                    return 9 if progress.memory_error else 7
                return 0


def render(job, lock, workdir):
    output = workdir / "result.png"
    cmd = arguments(job, output)
    if not os.access(cmd[0], os.X_OK) or not Path(cmd[2]).is_dir():
        return 5
    if CANCELLED:
        return 130
    progress = Progress(job["steps"])
    start = time.monotonic()
    with subprocess.Popen(cmd, cwd=workdir, shell=False, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          start_new_session=True, pass_fds=(lock.fileno(),)) as child:
        try:
            event("started")
            code = monitor(child, progress, start)
        finally:
            terminate(child)
    event("finished", elapsedMs=round((time.monotonic() - start) * 1000))
    if code:
        return code
    if output.is_symlink() or not output.is_file():
        return 8
    with output.open("rb") as fp:
        if fp.read(8) != b"\x89PNG\r\n\x1a\n":
            return 8
        fp.seek(0)
        for block in iter(lambda: fp.read(65536), b""):
            if CANCELLED:
                return 130
            sys.stdout.buffer.write(block)
    return 0


def main():
    job = json.loads(sys.stdin.buffer.read())
    CACHE.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (CACHE / "generation.lock").open("a+b") as lock:
        waiting = False
        while not CANCELLED:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if not waiting:
                    event("waiting")
                    waiting = True
                time.sleep(0.2)
        if CANCELLED:
            return 130
        with tempfile.TemporaryDirectory(prefix="local-mflux-") as tmp:
            return render(job, lock, Path(tmp))


def cancel(_signum, _frame):
    global CANCELLED
    CANCELLED = True


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, cancel)
    signal.signal(signal.SIGINT, cancel)
    try:
        sys.exit(main())
    except (ValueError, KeyError, TypeError):
        sys.exit(2)
    except Exception:
        sys.exit(7)
