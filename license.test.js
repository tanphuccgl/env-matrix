"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict"), { License, CACHE_MS } = require("./license.js");
function context() { const m = new Map(); return { secrets: { get: async k => m.get("s:"+k), store: async(k,v)=>m.set("s:"+k,v), delete: async k=>m.delete("s:"+k) }, globalState: { get:k=>m.get("g:"+k), update:async(k,v)=>v===undefined?m.delete("g:"+k):m.set("g:"+k,v) }, m }; }
test("checks product-specific organization and benefit", () => {
  const l = new License(context());
  assert.throws(() => l.check({ status:"granted", organization_id:"wrong", benefit_id:"wrong" }), /another product/);
});
test("fresh entitlement cache works without network and expires", async () => {
  const c=context(), l=new License(c); await c.secrets.store("envMatrix.licenseKey","key"); await c.globalState.update("envMatrix.entitlement",{activationId:"a",verifiedAt:Date.now(),expiresAt:null});
  l.validate=async()=>{throw Error("network should not run")}; assert.equal(await l.isPro(),true);
  await c.globalState.update("envMatrix.entitlement",{activationId:"a",verifiedAt:Date.now()-CACHE_MS-1,expiresAt:null}); assert.equal(await l.isPro(),false);
});
