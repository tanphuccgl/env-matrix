"use strict";
const vscode=require("vscode"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
exports.run=async()=>{
 const ext=vscode.extensions.getExtension("phuc-apps.env-matrix");assert(ext,"Extension registered");await ext.activate();
 const demo=await vscode.commands.executeCommand("envMatrix.demo");assert.equal(demo.missing[0].key,"SHARED_TOKEN");assert.equal(demo.extra[0].key,"REGION");assert.equal(demo.empty[0].key,"PORT");
 const editors=vscode.window.visibleTextEditors;assert(editors.some(e=>e.document.languageId==="markdown"));const report=editors.find(e=>e.document.languageId==="markdown").document.getText();assert(report.includes("Missing in target"));assert(!report.includes("example-only"));
 const out={passed:true,results:["Extension activated in isolated native host","Safe demo opened a native Markdown comparison","Synthetic value omitted from report"]};
 fs.mkdirSync(path.join(__dirname,"reports"),{recursive:true});fs.writeFileSync(path.join(__dirname,"reports/host-tests.json"),JSON.stringify(out,null,2));console.log("ENV_MATRIX_HOST_PASS");
};
