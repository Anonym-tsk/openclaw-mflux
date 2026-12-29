import assert from "node:assert/strict";
import {mkdtemp, mkdir, writeFile, rm, readFile} from "node:fs/promises";
import {homedir,tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {createMfluxTool} from "../local-mflux/dist/tool.js";
import {record} from "../local-mflux/dist/queue.js";

const tmp=await mkdtemp(join(tmpdir(),"local-mflux-tests-"));
const originalHome=process.env.HOME;
process.env.HOME=tmp;
try {
  assert.equal(homedir(),tmp);
  await mkdir(join(tmp,".local/bin"),{recursive:true});
  // A fake CLI only writes sentinel bytes to test transport, never an actual image.
  const cli=String.raw`#!/usr/bin/python3
import time,os,pathlib,sys
argv=sys.argv
base=argv[argv.index('--base-model')+1]
cli, guidance = {
    'flux2-klein-4b': ('flux2', True),
    'z-image-turbo': ('z-image-turbo', False),
    'qwen-image-2.1-turbo': ('qwen-2.1', True),
}[base]
assert pathlib.Path(argv[0]).name == 'mflux-generate-' + cli
assert argv[argv.index('--model')+1] == str(pathlib.Path.home()/'models'/(base+'-q4'))
assert argv[argv.index('--compute-precision')+1] == 'float16'
assert argv[argv.index('--mlx-cache-limit-gb')+1] == '2'
assert ('--guidance' in argv) == guidance
assert not guidance or argv[argv.index('--guidance')+1] == '1.0'
assert '--small-text-encoder' not in argv and '--quantize' not in argv
assert 'HF_HUB_OFFLINE' not in os.environ and 'TRANSFORMERS_OFFLINE' not in os.environ
prompt=next(s[9:] for s in argv if s.startswith('--prompt='))
n=int(argv[argv.index('--steps')+1])
if prompt=="oom":
    print("out of memory",file=sys.stderr)
    sys.exit(1)
if prompt=="long":
    time.sleep(8)
if prompt!="silent":
    for i in range(1,n+1):
        print(f"\r{round(i*100/n)}%|###| {i}/{n} [00:01, 1s/it]",end="",flush=True,file=sys.stderr)
        time.sleep(0.035)
pathlib.Path(argv[argv.index('--output')+1]).write_bytes(
    bytes.fromhex("89504e470d0a1a0a")+base.encode()+b"0"*60+bytes.fromhex("0000000049454e44ae426082"))
`;
  for(const [name,base] of [["flux2","flux2-klein-4b"],["z-image-turbo","z-image-turbo"],["qwen-2.1","qwen-image-2.1-turbo"]]) {
    await writeFile(join(tmp,".local/bin/mflux-generate-"+name),cli,{mode:0o700});
    await mkdir(join(tmp,"models",base+"-q4"),{recursive:true});
  }
  const agents=["guest","main"].map(agentId=>createMfluxTool({agentId},async b=>{
    assert(b.includes(agentId==="guest"?"z-image-turbo":"flux2-klein-4b") || b.includes("qwen-image-2.1-turbo"));
    return {path:"/test/media/tool-image-generation/"+agentId+".png"};
  }));
  assert.equal(createMfluxTool({agentId:""}),null);
  const notices={};
  function start(agent,id,prompt,signal,mode=agent?"fast":"hq") {
    notices[id]=[];
    return agents[agent].execute(id,{prompt,mode},signal,u=>{
      assert.equal(u.progress.privacy,"public");assert.equal(u.progress.visibility,"channel");
      assert.deepEqual(u.content,[]);
      notices[id].push(u.progress.text);
    });
  }
  const ctrl=new AbortController();
  const a=start(0,"1","test-secret");
  const b=start(1,"2","cancel-pending",ctrl.signal).catch(e=>e.name);
  const c=start(1,"3","test-secret");
  assert(notices[3].some(t=>t.includes("Queue position 3 · 2 ahead")));
  ctrl.abort();
  assert(notices[3].some(t=>t.includes("Queue position 2 · 1 ahead")));
  assert.equal(await b,"AbortError");
  const [a1,c1]=await Promise.all([a,c]);
  assert.equal(a1.content[0].text.split("\n")[1],"MEDIA:/test/media/tool-image-generation/guest.png");
  assert.equal(c1.content[0].text.split("\n")[1],"MEDIA:/test/media/tool-image-generation/main.png");
  assert(a1.content[0].text.includes("Generated in "));
  assert(c1.details.waitMs>=a1.details.renderMs);
  for(const [id,n] of [[1,8],[3,6]]) {
    for(let i=1;i<=n;i++)assert(notices[id].some(t=>t.includes(i+"/"+n)));
  }
  const oom=await start(1,"4","oom");
  assert(!oom.details.ok && oom.content[0].text.includes("Not enough memory"));
  const silent=await start(1,"5","silent");
  assert(silent.details.ok && !notices[5].some(t=>t.includes("/6")));
  const controller=new AbortController();
  const hanging=start(0,"6","long",controller.signal).catch(e=>e.name);
  const after=start(1,"7","next");
  for(let i=0;i<100&&!notices[6].some(t=>t.includes("Generating"));i++)await delay(20);
  assert(notices[6].some(t=>t.includes("Generating")));
  controller.abort();
  assert.equal(await hanging,"AbortError");
  assert((await after).details.ok);
  const simulated=createMfluxTool({agentId:"main"},null,{run:async()=>{throw Object.assign(new Error(),{code:124})}});
  const result=await simulated.execute("8",{prompt:"never logged"});
  assert(result.details.timedOut && result.details.timeoutMs===600000);
  await record({event:"test_end"});
  const data=await readFile(join(tmp,"Library/Logs/openclaw/local-mflux.jsonl"),"utf8");
  assert(!data.includes("test-secret")&&!data.includes("never logged")&&!data.includes("prompt"));
  const logs=data.trim().split("\n").map(line=>JSON.parse(line));
  for (const event of ["saved","queued","started","cancelled","error","timeout"])assert(logs.some(l=>l.event===event));
  assert.equal(logs.filter(l=>l.event==="saved").length,4);
  assert.equal(a1.details.mode,"quality");
  const trio = await Promise.all([
    start(1,"fast","forest",undefined,"fast"),
    start(0,"ultra","portrait",undefined,"ultra"),
    start(0,"quality","harbor",undefined,"quality")
  ]);
  for (const [index,mode,model,steps] of [[0,"fast","FLUX.2 Klein",6],[1,"ultra","Qwen Image 2.1 Turbo",8],[2,"quality","Z-Image Turbo",8]]) {
    const {details,content} = trio[index];
    assert.equal(details.mode,mode,content[0].text);
    assert(content[0].text.includes(model));
    assert(notices[mode].some(t=>t.includes(model) && t.includes(steps+"/"+steps)));
    if(index) assert(notices[mode].some(t=>t.includes(model) && t.includes(index+" ahead")));
    if(index) assert(details.waitMs>=trio[index-1].details.renderMs);
  }
  const mainUltra=await start(1,"mainUltra","portrait",undefined,"ultra");
  assert.equal(mainUltra.details.mode,"ultra");
  assert.equal(mainUltra.content[0].text.split("\n")[1],"MEDIA:/test/media/tool-image-generation/main.png");
  const defaultResult=await agents[0].execute("default",{prompt:"forest"});
  assert.equal(defaultResult.details.mode,"quality");
  for (const invalid of [{mode:"other"},{mode:"constructor"},{mode:"ultra",steps:-1},{mode:"fast",cli:"test"}]) {
    assert.equal((await agents[1].execute("invalid",{prompt:"test",...invalid})).details.ok,false);
  }
  await rm(join(tmp,".local/bin/mflux-generate-qwen-2.1"));
  const missing=await start(1,"missing","portrait",undefined,"ultra");
  assert(!missing.details.ok && missing.content[0].text.includes("Qwen"));
  assert((await start(1,"recovered","forest")).details.ok);
  await record({event:"test_end"});
  console.log("PASS all presets, hq alias, defaults, FP16, 2 GB cache, full encoders, both agents, missing CLI");
  console.log("PASS FIFO, progress, routing, timing, waiting and active cancellation, error recovery, privacy, timeouts");
} finally {
  if(originalHome)process.env.HOME=originalHome;else delete process.env.HOME;
  await rm(tmp,{recursive:true,force:true});
}
