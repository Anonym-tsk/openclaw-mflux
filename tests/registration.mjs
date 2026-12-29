import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";

// Check the shipped plugin entry offline. Never open a live Gateway or media store.
const base = new URL("../", import.meta.url);
const json = async name => JSON.parse(await readFile(new URL(name, base), "utf8"));
const meta = await json("package.json");
const manifest = await json("openclaw.plugin.json");
assert.equal(meta.version, "1.3.0");
assert.equal(manifest.id, "openclaw-mflux");
assert.equal(meta.name, manifest.id);
assert.deepEqual(manifest.legacyPluginIds, ["local-mflux"]);
assert.equal(manifest.name, "OpenClaw MFLUX");
const modules = new Map([
  ["openclaw/plugin-sdk/plugin-entry", "export const definePluginEntry = entry => entry;"],
  ["openclaw/plugin-sdk/media-store", "export function saveMediaBuffer(){throw Error('unexpected write')}"]
]);
const hooks = registerHooks({
  resolve(id, context, next) {
    if (!modules.has(id)) return next(id, context);
    return {shortCircuit:true, url:"data:text/javascript," + encodeURIComponent(modules.get(id))};
  }
});
try {
  const {default: entry} = await import(new URL(meta.openclaw.extensions[0], base));
  assert.equal(entry.id, manifest.id);
  assert.equal(entry.name, manifest.name);
  const registrations = [];
  entry.register({registerTool(factory,opts) { registrations.push({factory,opts}); }});
  assert.equal(registrations.length,1);
  const [{factory,opts}] = registrations;
  assert.equal(opts.name,"mflux_generate");
  assert.deepEqual(manifest.contracts.tools, [opts.name]);
  assert.equal(opts.workspaceAccess,false);
  assert.equal(opts.optional,true);
  assert.equal(typeof opts.promptGuidance,"string");
  const rules = opts.promptGuidance;
  for (const token of ["mflux_generate","fast","quality","ultra","hq","English","lettering","queue","MEDIA:","resend","this conversation","report the error briefly in English","exec","message tool"]) {
    assert.ok(rules.includes(token), "Missing guidance for " + token);
  }
  assert(!rules.includes("/Users/") && !rules.includes("sourceReply"));
  for (const agentId of ["main","guest","studio"]) {
    const tool = factory({agentId});
    assert.equal(tool.name,opts.name);
    assert.equal(tool.label,manifest.name);
    for (const flag of ["sandboxed","backgroundRun","memoryFlush"]) {
      assert.equal(factory({agentId,[flag]:true}),null);
    }
  }
  for (const agentId of ["", "  ", null, undefined]) assert.equal(factory({agentId}),null);
  const pluginConfig = { defaultMode:"ultra", width:832, models:{ fast:{ steps:4, path:"/test/private-dir" } } };
  entry.register({pluginConfig, registerTool(factory,opts) { registrations.push({factory,opts}); }});
  const custom = registrations[1];
  assert.match(custom.opts.promptGuidance, /Default to ultra/);
  const params = custom.factory({agentId:"studio"}).parameters;
  assert.match(params.properties.width.description,/832/);
  assert.match(params.properties.steps.description,/fast 4/);
  assert.match(params.properties.mode.description,/Default: ultra/);
  assert(!JSON.stringify([params,custom.opts]).includes("private-dir"));
  assert.match(opts.promptGuidance,/Default to quality/);
  console.log("PASS plugin entry with stub SDK, named tool, custom agents and config, promptGuidance ("+rules.length+" chars)");
} finally {
  hooks.deregister();
}
