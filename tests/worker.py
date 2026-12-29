import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import fcntl

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"local-mflux/dist"))
import render

assert render.TIMEOUT == 600
events=[]
render.event=lambda name,**data:events.append((name,data))
p=render.Progress(6)
p.feed(b"Loading shards: 100%|###| 6/6 [00:03]\r")
p.feed(b"50%|###| 3/")
p.feed(b"6 [00:03")
assert events==[("step",{"current":3})]
p.feed(b"\r50%|###| 3/6 [00:03\r83%|###| 5/6 [00:01]\n")
assert [x[1]["current"] for x in events]==[3,5]
with tempfile.TemporaryDirectory() as td:
    # A shorter deadline for this subprocess only. Hold the lock for longer.
    job=json.dumps(dict(prompt="test",mode="fast",steps=6,width=1024,height=1024)).encode()
    src="""import sys, pathlib
sys.path.insert(0,sys.argv[1])
import render
render.CACHE=pathlib.Path(sys.argv[2])
render.TIMEOUT=.3
render.arguments=lambda job,output:[sys.executable,'-c','import time; time.sleep(15)']
render.os.access=lambda *a:True
render.Path.is_dir=lambda *a:True
sys.exit(render.main())"""
    with open(Path(td)/"generation.lock","a+b") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        proc=subprocess.Popen([sys.executable,"-B","-c",src,sys.path[0],td],
                              stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        proc.stdin.write(job)
        proc.stdin.flush()
        proc.stdin.close()
        assert json.loads(proc.stderr.readline())["event"]=="waiting"
        time.sleep(.45)
        assert proc.poll() is None
        fcntl.flock(lock,fcntl.LOCK_UN)
        assert proc.wait(timeout=4)==124
        records=[json.loads(line) for line in proc.stderr.readlines()]
        assert records[0]["event"]=="started" and 280 <= records[-1]["elapsedMs"] < 1600
        fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
print("PASS progress fragments, timeout starts after file lock, child termination and lock release")
