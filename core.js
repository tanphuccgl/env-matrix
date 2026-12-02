"use strict";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 50;
const MAX_KEYS = 5000;
const KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const SECRETISH = /(?:secret|token|password|passwd|api[-_.]?key|private[-_.]?key|credential|cookie|authorization)/i;

function safeName(name) {
  return String(name || "environment").replace(/\\/g, "/").split("/").map(part => part === ".." ? "_" : encodeURIComponent(part)).join("/");
}

function parseEnv(text, filename = ".env") {
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES)
    throw Error("Env Matrix supports at most 2 MB per file.");
  if (text.includes("\0")) throw Error("NUL bytes are not valid in dotenv files.");
  const entries = new Map(), duplicates = [], issues = [], lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const start = i, raw = lines[i], trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    let body = /^export\s+/.test(trimmed) ? trimmed.replace(/^export\s+/, "") : trimmed;
    const eq = body.indexOf("=");
    if (eq < 1) {
      issues.push({ code: "invalid-line", line: i + 1, message: "Expected KEY=VALUE." });
      continue;
    }
    const key = body.slice(0, eq).trim();
    if (!KEY.test(key)) {
      issues.push({ code: "invalid-key", line: i + 1, message: "Invalid variable name." });
      continue;
    }
    let source = body.slice(eq + 1).trimStart(), quote = null, value = "", closed = true;
    if (source[0] === '"' || source[0] === "'") {
      quote = source[0]; source = source.slice(1); closed = false;
      while (true) {
        let escaped = false, end = -1;
        for (let j = 0; j < source.length; j++) {
          if (quote === '"' && source[j] === "\\" && !escaped) { escaped = true; continue; }
          if (source[j] === quote && !escaped) { end = j; break; }
          escaped = false;
        }
        if (end >= 0) {
          value += source.slice(0, end); closed = true;
          const tail = source.slice(end + 1).trim();
          if (tail && !tail.startsWith("#"))
            issues.push({ code: "trailing-content", line: i + 1, key, message: "Unexpected content after quoted value." });
          break;
        }
        value += source;
        if (++i >= lines.length) break;
        value += "\n"; source = lines[i];
      }
      if (!closed) {
        issues.push({ code: "unterminated-quote", line: start + 1, key, message: "Quoted value is not closed." });
        continue;
      }
    } else {
      let end = source.length;
      for (let j = 0; j < source.length; j++) {
        if (source[j] === "#") { end = j; break; }
      }
      value = source.slice(0, end).trimEnd();
    }
    const item = { key, value, quote, empty: value.length === 0, line: start + 1, endLine: i + 1, filename: safeName(filename) };
    if (entries.has(key)) duplicates.push({ key, firstLine: entries.get(key).line, line: start + 1 });
    else {
      if (entries.size >= MAX_KEYS) throw Error("A dotenv file may contain at most 5,000 unique variables.");
      entries.set(key, item);
    }
  }
  return { entries, duplicates, issues, filename: safeName(filename) };
}

function compareEnvs(reference, target) {
  const missing = [], extra = [], empty = [], duplicate = [...target.duplicates];
  for (const [key, item] of reference.entries) {
    const other = target.entries.get(key);
    if (!other) missing.push({ key, referenceLine: item.line });
    else if (other.empty) empty.push({ key, line: other.line });
  }
  for (const [key, item] of target.entries)
    if (!reference.entries.has(key)) extra.push({ key, line: item.line });
  const sort = (a, b) => a.key.localeCompare(b.key);
  return { reference: reference.filename, target: target.filename, missing: missing.sort(sort), extra: extra.sort(sort), empty: empty.sort(sort), duplicate: duplicate.sort(sort), parseIssues: [...reference.issues.map(x => ({ ...x, file: reference.filename })), ...target.issues.map(x => ({ ...x, file: target.filename }))] };
}

function refsFor(item) {
  if (item.quote === "'") return [];
  const refs = [], s = item.value;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\") { i++; continue; }
    if (s[i] !== "$") continue;
    let m = s.slice(i).match(/^\$\{([A-Za-z_][A-Za-z0-9_.-]*)\}/) || s.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_.-]*)/);
    if (m) { refs.push(m[1]); i += m[0].length - 1; }
  }
  return [...new Set(refs)];
}

function matchesType(value, type) {
  if (type === "string") return true;
  if (type === "boolean") return /^(?:true|false)$/i.test(value);
  if (type === "integer") return /^[+-]?(?:0|[1-9]\d*)$/.test(value);
  if (type === "number") return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value);
  if (type === "url") { try { const u = new URL(value); return ["http:", "https:"].includes(u.protocol); } catch { return false; } }
  return false;
}

function validateContract(contract) {
  if (!contract || typeof contract !== "object" || Array.isArray(contract)) throw Error("Contract must be a JSON object.");
  const allowed = new Set(["string", "boolean", "integer", "number", "url"]), clean = Object.create(null);
  for (const [key, raw] of Object.entries(contract)) {
    if (!KEY.test(key)) throw Error("Contract contains an invalid variable name.");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error("Each contract rule must be an object.");
    const type = raw.type || "string";
    if (!allowed.has(type)) throw Error("Unsupported contract type for " + key + ".");
    if (raw.enum !== undefined && (!Array.isArray(raw.enum) || raw.enum.length > 100 || raw.enum.some(x => typeof x !== "string" || x.length > 500))) throw Error("Enum must contain at most 100 short strings.");
    if (raw.enum && SECRETISH.test(key)) throw Error("Enum rules are not allowed for secret-like variable names. Use a type-only rule so secret values cannot enter settings or presets.");
    clean[key] = { required: raw.required === true, type, ...(raw.enum ? { enum: [...new Set(raw.enum)] } : {}) };
  }
  return clean;
}

function analyzeMatrix(files, rawContract = {}) {
  if (!Array.isArray(files) || files.length < 2 || files.length > MAX_FILES) throw Error("Select 2–50 dotenv files.");
  const contract = validateContract(rawContract), allKeys = [...new Set(files.flatMap(f => [...f.parsed.entries.keys()]))].sort(), rows = [], issues = [];
  for (const key of allKeys) {
    const cells = [];
    for (const f of files) {
      const item = f.parsed.entries.get(key), cell = { file: safeName(f.name), present: !!item, empty: item?.empty ?? false, line: item?.line ?? null };
      cells.push(cell);
      const rule = contract[key];
      if (rule && item) {
        if (!item.empty && !matchesType(item.value, rule.type)) issues.push({ severity: "error", code: "type", key, file: safeName(f.name), line: item.line, rule: rule.type });
        if (!item.empty && rule.enum && !rule.enum.includes(item.value)) issues.push({ severity: "error", code: "enum", key, file: safeName(f.name), line: item.line, rule: "allowed values" });
        if (item.empty && rule.required) issues.push({ severity: "error", code: "required-empty", key, file: safeName(f.name), line: item.line, rule: "required non-empty" });
      }
      if (rule?.required && !item) issues.push({ severity: "error", code: "required", key, file: safeName(f.name), line: null, rule: "required" });
    }
    rows.push({ key, cells });
  }
  for (const [key, rule] of Object.entries(contract)) if (rule.required && !allKeys.includes(key)) {
    rows.push({ key, cells: files.map(f => ({ file: safeName(f.name), present: false, empty: false, line: null })) });
    for (const f of files) issues.push({ severity: "error", code: "required", key, file: safeName(f.name), line: null, rule: "required" });
  }
  for (const f of files) {
    for (const d of f.parsed.duplicates) issues.push({ severity: "error", code: "duplicate", key: d.key, file: safeName(f.name), line: d.line, rule: "unique key" });
    for (const p of f.parsed.issues) issues.push({ severity: "error", code: p.code, key: p.key || null, file: safeName(f.name), line: p.line, rule: p.message });
    const graph = new Map();
    for (const [key, item] of f.parsed.entries) {
      const allRefs = refsFor(item), refs = allRefs.slice(0, 100); graph.set(key, refs);
      if (allRefs.length > 100) issues.push({ severity: "warning", code: "reference-limit", key, file: safeName(f.name), line: item.line, rule: "first 100 unique references checked" });
      for (const ref of refs) if (!f.parsed.entries.has(ref)) issues.push({ severity: "warning", code: "undefined-reference", key, reference: ref, file: safeName(f.name), line: item.line, rule: "defined reference" });
    }
    const state = new Map(), reported = new Set();
    for (const root of graph.keys()) {
      if (state.get(root) === 2) continue;
      const stack = [{ key: root, index: 0 }], path = [], positions = new Map();
      while (stack.length) {
        const frame = stack[stack.length - 1];
        if (!positions.has(frame.key)) { positions.set(frame.key, path.length); path.push(frame.key); state.set(frame.key, 1); }
        const neighbors = (graph.get(frame.key) || []).filter(x => graph.has(x));
        if (frame.index >= neighbors.length) { state.set(frame.key, 2); positions.delete(frame.key); path.pop(); stack.pop(); continue; }
        const next = neighbors[frame.index++];
        if (positions.has(next)) {
          const cycle = path.slice(positions.get(next)).concat(next), signature = [...new Set(cycle)].sort().join("|");
          if (!reported.has(signature)) { reported.add(signature); issues.push({ severity: "error", code: "reference-cycle", key: next, file: safeName(f.name), line: f.parsed.entries.get(next)?.line || null, rule: cycle.join(" -> ") }); }
        } else if (state.get(next) !== 2) stack.push({ key: next, index: 0 });
      }
    }
  }
  return { files: files.map(f => safeName(f.name)), rows: rows.sort((a,b) => a.key.localeCompare(b.key)), issues, contract: Object.fromEntries(Object.entries(contract).map(([key, r]) => [key, { required:r.required, type:r.type, ...(r.enum?{enumCount:r.enum.length}:{}) }])), notice: "Values and enum choices are intentionally omitted. Filenames, variable names and rule names can still be sensitive; review before sharing." };
}

function markdownReport(result) {
  const esc = x => String(x).replace(/\|/g, "\\|");
  let out = `# Env Matrix release report\n\nValues are intentionally omitted. Filenames and variable names can still be sensitive.\n\n| Variable | ${result.files.map(esc).join(" | ")} |\n|---|${result.files.map(() => "---").join("|")}|\n`;
  for (const row of result.rows) out += `| ${esc(row.key)} | ${row.cells.map(c => c.present ? (c.empty ? "empty" : "present") : "missing").join(" | ")} |\n`;
  out += "\n## Findings\n\n";
  if (!result.issues.length) out += "No findings.\n";
  else for (const x of result.issues) out += `- **${x.severity.toUpperCase()}** ${esc(x.file)}${x.line ? `:${x.line}` : ""} — ${x.code}${x.key ? ` for \`${esc(x.key)}\`` : ""}${x.reference ? ` references \`${esc(x.reference)}\`` : ""}.\n`;
  return out;
}

function blankExample(parsed) {
  return [...parsed.entries.keys()].sort().map(key => `${key}=`).join("\n") + "\n";
}

module.exports = { parseEnv, compareEnvs, analyzeMatrix, markdownReport, blankExample, validateContract, refsFor, matchesType, safeName, MAX_BYTES, MAX_FILES, MAX_KEYS, SECRETISH };
