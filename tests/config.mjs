import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveConfig } from "../local-mflux/dist/config.js";
import { createMfluxTool } from "../local-mflux/dist/tool.js";

const {configSchema} = JSON.parse(await readFile(new URL("../local-mflux/openclaw.plugin.json", import.meta.url)));
function defaults(schema) {
  if (schema.type !== "object") return schema.default;
  assert.equal(schema.additionalProperties,false);
  return Object.fromEntries(Object.entries(schema.properties).map(([k,v])=>[k,defaults(v)]));
}
assert.deepEqual(resolveConfig(defaults(configSchema)), resolveConfig());
for (const bad of [
  {defaultMode:"unknown"}, {width:-8}, {height:0}, {timeoutSeconds:0},
  {mlxCacheLimitGb:-1}, {computePrecision:"float32"}, {binDir:"./bin"},
  {models:{fast:{path:"weights"}}}, {models:{ultra:{steps:0}}},
  {models:{quality:{guidance:1}}}, {models:{fast:{guidance:-1}}}
]) assert.throws(()=>resolveConfig(bad),/local-mflux/);

const home=await mkdtemp(join(tmpdir(),"local-mflux-config-"));
const originalHome=process.env.HOME;
process.env.HOME=home;
try {
  const binDir=join(home,"custom cli");
  const modelPath=join(home,"my models","turbo");
  await mkdir(binDir);
  await mkdir(modelPath,{recursive:true});
  // Record exactly what the worker passes to MFLUX. No models or network required.
  await writeFile(join(binDir,"mflux-generate-qwen-2.1"),String.raw`#!/usr/bin/python3
import json,pathlib,sys,time
args=sys.argv[1:]
(pathlib.Path.home()/"args.json").write_text(json.dumps(args))
if "--prompt=slow" in args:
    time.sleep(20)
pathlib.Path(args[args.index("--output")+1]).write_bytes(
    bytes.fromhex("89504e470d0a1a0a")+b"x"*64+bytes.fromhex("0000000049454e44ae426082"))
`,{mode:0o700});
  const settings = {
    binDir, defaultMode:"ultra", width:832, height:640, computePrecision:"default",
    timeoutSeconds:10, mlxCacheLimitGb:3,
    models:{ultra:{path:"~/my models/turbo",steps:4,guidance:1.5}}
  };
  const ctx={agentId:"art-studio"};
  const save=async()=>({path:"/test/media/tool-image-generation/test.png"});
  const tool=createMfluxTool(ctx,save,{config:resolveConfig(settings),log:()=>{}});
  const readArgs=async()=>JSON.parse(await readFile(join(home,"args.json")));
  const prompt="--output=unwanted.png";
  const first=await tool.execute("one",{prompt});
  assert.equal(first.details.ok,true,first.content[0].text);
  assert.equal(first.details.mode,"ultra");
  const args=await readArgs();
  assert.deepEqual(args.slice(0,-2),[
    "--model",modelPath,"--base-model","qwen-image-2.1-turbo","--mlx-cache-limit-gb","3",
    "--prompt="+prompt,"--steps","4","--guidance","1.5","--width","832","--height","640"
  ]);
  assert.equal(args.at(-2),"--output");
  const second=await tool.execute("two",{prompt:"forest",width:512,height:512,steps:9});
  assert.equal(second.details.ok,true);
  const overrides=await readArgs();
  for (const [k,v] of [["--width","512"],["--height","512"],["--steps","9"]]) {
    assert.equal(overrides[overrides.indexOf(k)+1],v);
  }
  for(const key of ["binDir","modelPath","models","guidance","computePrecision","timeoutSeconds","mlxCacheLimitGb"]){
    assert.equal((await tool.execute("invalid",{prompt:"ignored",[key]:"x"})).details.ok,false);
  }
  assert.deepEqual(await readArgs(),overrides);
  const short=createMfluxTool(ctx,save,{config:resolveConfig({...settings,timeoutSeconds:1}),log:()=>{}});
  const timeout=await short.execute("slow",{prompt:"slow"});
  assert.match(timeout.content[0].text, /MFLUX timed out after 1 s of active rendering\./);
  assert.equal(timeout.details.timeoutMs,1000);
  assert.equal(timeout.details.timedOut,true);
  assert(!timeout.content[0].text.includes("MEDIA:"));
  assert((await tool.execute("recovered",{prompt:"harbor"})).details.ok);
  console.log("PASS schema defaults, private operator settings, custom paths and flags, overrides, timeout and recovery");
} finally {
  if (originalHome===undefined) delete process.env.HOME;
  else process.env.HOME=originalHome;
  await rm(home,{recursive:true,force:true});
}
