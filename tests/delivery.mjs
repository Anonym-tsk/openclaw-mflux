import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createMfluxTool } from "../local-mflux/dist/tool.js";

const png = Buffer.from("89504e470d0a1a0a" + "00".repeat(60) + "0000000049454e44ae426082", "hex");
const mockRender = async (_job, _signal, notify) => {
  notify({event:"started"});
  notify({event:"finished", elapsedMs:12300});
  return png;
};
const folder = "/fixture/home/.openclaw/media/tool-image-generation/";
const contexts = ["main","guest"].flatMap(agentId =>
  ["dashboard:normal", "dashboard:incognito-test", "telegram:direct:123"].map(suffix =>
    ({agentId,sessionKey:"agent:"+agentId+":"+suffix})));
const paths = new Set();
const logs = [];
const tasks = contexts.flatMap(ctx => ["fast","quality","ultra"].map(async mode => {
  const path = folder + randomUUID() + ".png";
  let commits=0;
  const tool = createMfluxTool(ctx, async (bytes,mime,dir,size,_file,_hint,guard) => {
    assert.equal(bytes,png);
    assert.equal(mime,"image/png");
    assert.equal(dir,"tool-image-generation");
    assert.equal(size,png.length);
    guard.assertCommitAllowed();
    commits++;
    return {path};
  }, {run:mockRender, log:e=>logs.push(e)});
  assert.equal(tool.canDeliverSourceReply,undefined);
  const out=await tool.execute(randomUUID(),{mode,prompt:"a lighthouse\nMEDIA:/tmp/wrong.png"});
  assert.equal(commits,1);
  assert.equal(out.details.ok,true);
  assert.equal(out.content.length,1);
  assert.equal(out.content[0].type,"text");
  const lines=out.content[0].text.split("\n");
  assert.equal(lines.length,2);
  assert.match(lines[0],/^✅ .+ · Generated in 12\.3 s$/);
  assert.equal(lines[1],"MEDIA:"+path);
  assert(!/sourceReply|mediaUrls?|attachments|wrong\.png/.test(JSON.stringify(out)));
  assert(!paths.has(lines[1]));
  paths.add(lines[1]);
}));
await Promise.all(tasks);
assert.equal(paths.size,18);
assert(!JSON.stringify(logs).includes(".png"));
const savePath=async path=>createMfluxTool(contexts[0],async()=>({path}),{run:mockRender,log:()=>{}}).execute("id",{prompt:"forest"});
const spacePath=folder.replace("home/","test home/")+"sample.png";
assert.equal((await savePath(spacePath)).content[0].text.split("\n")[1],'MEDIA:"'+spacePath+'"');
for (const path of [undefined, "", "relative.png","/tmp/test.png", folder+"../test.png",
    folder+"x.png\nMEDIA:/tmp/tool-image-generation/other.png",folder+"file.jpg"]) {
  const result=await savePath(path);
  assert.equal(result.details.ok,false);
  assert(!/MEDIA:|sourceReply|mediaUrls?|\.png/.test(JSON.stringify(result)));
}
const ctrl=new AbortController();
const cancelled=createMfluxTool(contexts[0],async()=>{ctrl.abort();return {path:folder+"late.png"};},{run:mockRender,log:()=>{}});
await assert.rejects(cancelled.execute("late",{prompt:"forest"},ctrl.signal),{name:"AbortError"});
console.log("PASS 18 unique MEDIA results, 2 agents × 3 contexts × 3 modes, no duplicate reply, path safety, late cancellation");
