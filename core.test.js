"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict");
const { parseEnv, compareEnvs, analyzeMatrix, markdownReport, blankExample, validateContract, refsFor, safeName, MAX_BYTES } = require("./core.js");

test("parses common dotenv syntax without evaluating values", () => {
  const p = parseEnv("# comment\nexport API_URL=https://example.test # note\nEMPTY=\nQUOTED=\"hello # still value\" # tail\nSINGLE='${NO_EXPAND}'\nMULTI=\"one\ntwo\"\nESCAPED=\\$NOPE\n", ".env.dev");
  assert.deepEqual([...p.entries.keys()], ["API_URL", "EMPTY", "QUOTED", "SINGLE", "MULTI", "ESCAPED"]);
  assert.equal(p.entries.get("API_URL").value, "https://example.test");
  assert.equal(p.entries.get("QUOTED").value, "hello # still value");
  assert.equal(p.entries.get("MULTI").value, "one\ntwo");
  assert.deepEqual(refsFor(p.entries.get("SINGLE")), []);
  assert.deepEqual(refsFor(p.entries.get("ESCAPED")), []);
  assert.equal(p.issues.length, 0);
});

test("rejects or reports malformed input without exposing values", () => {
  const p = parseEnv("NO_EQUALS\n1BAD=value\nA='unterminated\nSECRET_TOKEN=super-secret\n", "sensitive/path.env");
  assert.deepEqual(p.issues.map(x => x.code), ["invalid-line", "invalid-key", "unterminated-quote"]);
  assert(!JSON.stringify(p.issues).includes("super-secret"));
  assert.throws(() => parseEnv("x".repeat(MAX_BYTES + 1)), /2 MB/);
  assert.throws(() => parseEnv("A=x\0y"), /NUL/);
});

test("duplicate semantics are first-value-wins and clearly reported", () => {
  const p = parseEnv("A=first\nA=second\nB=ok\n");
  assert.equal(p.entries.get("A").value, "first");
  assert.deepEqual(p.duplicates, [{ key: "A", firstLine: 1, line: 2 }]);
});

test("free compare finds missing extra empty duplicate and parse issues", () => {
  const a = parseEnv("A=1\nB=2\nC=3\n", "reference.env"), b = parseEnv("A=\nC=3\nD=4\nD=5\n", "target.env");
  const r = compareEnvs(a, b);
  assert.deepEqual(r.missing.map(x => x.key), ["B"]);
  assert.deepEqual(r.extra.map(x => x.key), ["D"]);
  assert.deepEqual(r.empty.map(x => x.key), ["A"]);
  assert.deepEqual(r.duplicate.map(x => x.key), ["D"]);
});

test("Pro matrix validates meaningful types and enum without returning values", () => {
  const files = [
    { name: ".env.dev", parsed: parseEnv("PORT=abc\nENABLED=true\nURL=ftp://bad\nMODE=prod\n") },
    { name: ".env.prod", parsed: parseEnv("PORT=443\nENABLED=yes\nURL=https://example.test\nMODE=qa\n") },
  ];
  const r = analyzeMatrix(files, { PORT: { required: true, type: "integer" }, ENABLED: { type: "boolean" }, URL: { type: "url" }, MODE: { enum: ["dev", "prod"] }, MISSING: { required: true } });
  assert(r.issues.some(x => x.code === "type" && x.key === "PORT"));
  assert(r.issues.some(x => x.code === "enum" && x.key === "MODE"));
  assert.equal(r.issues.filter(x => x.code === "required" && x.key === "MISSING").length, 2);
  const output = JSON.stringify(r);
  for (const value of ["abc", "443", "ftp://bad", "prod", "qa"]) assert(!output.includes(`\"${value}\"`));
});

test("references handle braces bare names escaped dollars undefined and cycles", () => {
  const parsed = parseEnv("A=${B}\nB=$C\nC=${A}\nD=$UNDEFINED\nE=\\$NOPE\nF='${LITERAL}'\n"), r = analyzeMatrix([{ name: "one", parsed }, { name: "two", parsed }]);
  assert(r.issues.some(x => x.code === "reference-cycle"));
  assert(r.issues.some(x => x.code === "undefined-reference" && x.reference === "UNDEFINED"));
  assert(!r.issues.some(x => x.reference === "NOPE" || x.reference === "LITERAL"));
});

test("contract rejects unsafe shapes and unsupported regex/type", () => {
  assert.throws(() => validateContract([]));
  assert.throws(() => validateContract({ "BAD KEY": { type: "string" } }));
  assert.throws(() => validateContract({ A: { type: "regex" } }), /Unsupported/);
  assert.throws(() => validateContract({ A: { enum: "x" } }), /Enum/);
  assert.throws(() => validateContract({ API_TOKEN: { enum: ["secret"] } }), /secret-like/);
  assert.deepEqual(Object.keys(validateContract({ A: { required: true, type: "number" } })), ["A"]);
});

test("required means present and non-empty; enum choices stay out of reports", () => {
  const r = analyzeMatrix([{name:"a",parsed:parseEnv("MODE=\n")},{name:"b",parsed:parseEnv("MODE=prod\n")}], {MODE:{required:true,enum:["prod","dev"]}});
  assert(r.issues.some(x=>x.code==="required-empty"));
  assert.equal(r.contract.MODE.enumCount,2);
  assert(!JSON.stringify(r).includes('"dev"'));
});

test("reports and examples never copy source values", () => {
  const p = parseEnv("API_TOKEN=do-not-leak\nPORT=1234\n"), r = analyzeMatrix([{ name: "one", parsed: p }, { name: "two", parsed: p }]);
  assert(!markdownReport(r).includes("do-not-leak"));
  assert.equal(blankExample(p), "API_TOKEN=\nPORT=\n");
});

test("50 file bound", () => {
  const p = parseEnv("A=1");
  assert.throws(() => analyzeMatrix(Array.from({ length: 51 }, (_, i) => ({ name: String(i), parsed: p }))), /2–50/);
});

test("relative file labels remain distinct without path traversal", () => {
  assert.notEqual(safeName("service one/.env"), safeName("service_one/.env"));
  assert(!safeName("../secret/.env").includes(".."));
});
