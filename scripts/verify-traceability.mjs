#!/usr/bin/env node
// Spec 42 §7 / testing item 6: every PRD ID marked Done in context/prd-traceability.md must cite at least one test
// file that exists and at least one cited test file must contain the ID (tests are named by requirement ID, PRD §17).
// Also checks the "Totals" line against the rows. Exit 1 with a list of problems; no dependencies, read-only.
//
//   node scripts/verify-traceability.mjs            check
//   node scripts/verify-traceability.mjs --report   also print every Done row's resolved evidence
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const report = process.argv.includes("--report");
const table = readFileSync(path.join(root, "context", "prd-traceability.md"), "utf8");

// Every test-looking file in the repo (no node_modules / build output), indexed by basename for bare citations.
const SKIP = new Set(["node_modules", ".git", ".next", "dist", "generated", "coverage"]);
const testFiles = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || name.startsWith(".test-db") || name.startsWith(".dev-db")) continue;
    const full = path.join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) walk(full);
    else if (/\.test\.tsx?$/.test(name)) testFiles.push(full);
  }
};
for (const dir of ["apps", "packages"]) walk(path.join(root, dir));
const rel = (file) => path.relative(root, file).split(path.sep).join("/");

const globToRegExp = (pattern) =>
  new RegExp(`(^|/)${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\//g, "(?:.*/)?").replace(/\*/g, "[^/]*")}$`);

/** A citation ("apps/api/src/x.test.ts", "mfa.int.test.ts", "lib/policy/*.test.ts") → matching test files. */
const resolve = (citation) => {
  const cleaned = citation.replace(/`/g, "").replace(/\s+\(.*?\)/g, "").trim(); // " (TOTP)" remarks, not "(dashboard)" path segments
  if (!/\.test\.tsx?$|\*/.test(cleaned)) return null; // not a test citation (prose)
  const matcher = globToRegExp(cleaned);
  return testFiles.filter((file) => matcher.test(rel(file)));
};

const problems = [];
const counts = {};
let rows = 0;

for (const line of table.split(/\r?\n/)) {
  const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
  if (cells.length < 6 || !/^[A-Z]{2,4}-\d{2,3}$/.test(cells[0])) continue;
  rows++;
  const [id, , , status, , tests] = cells;
  const kind = status.startsWith("Done") ? "Done" : status.startsWith("Partial") ? "Partial" : status.startsWith("Not started") ? "Not started" : status.startsWith("Deferred") ? "Deferred" : status.startsWith("Conflict") ? "Conflict" : `?${status}`;
  counts[kind] = (counts[kind] ?? 0) + 1;
  if (kind.startsWith("?")) problems.push(`${id}: unknown status "${status}"`);
  if (kind !== "Done") continue;

  const citations = tests.split(/[,;]/).map((part) => part.trim()).filter(Boolean);
  const resolved = citations.map((citation) => ({ citation, files: resolve(citation) })).filter((entry) => entry.files !== null);
  const missing = resolved.filter((entry) => entry.files.length === 0).map((entry) => entry.citation);
  const files = [...new Set(resolved.flatMap((entry) => entry.files))];
  if (resolved.length === 0) problems.push(`${id}: Done but cites no test file`);
  for (const citation of missing) problems.push(`${id}: cited test "${citation}" does not exist`);
  const naming = files.filter((file) => readFileSync(file, "utf8").includes(id));
  if (files.length > 0 && naming.length === 0) problems.push(`${id}: none of the cited test files mentions ${id}`);
  if (report) console.log(`${id}  ${naming.length}/${files.length} name it  ${files.map(rel).join(", ")}`);
}

const totals = table.match(/\*\*Totals:\*\*\s*(\d+) Done · (\d+) Partial · (\d+) Not started(?: · (\d+) Deferred)? \((\d+) IDs\)/);
if (!totals) problems.push("Totals line not found or not in the expected format");
else {
  const [, done, partial, notStarted, deferred, total] = totals.map(Number);
  const expected = { Done: done, Partial: partial, "Not started": notStarted, Deferred: deferred || 0 };
  for (const [kind, value] of Object.entries(expected)) {
    if ((counts[kind] ?? 0) !== value) problems.push(`Totals line says ${value} ${kind}, the rows have ${counts[kind] ?? 0}`);
  }
  if (rows !== total) problems.push(`Totals line says ${total} IDs, the table has ${rows} rows`);
}

console.log(`prd-traceability: ${rows} rows · ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(" · ")}`);
if (problems.length > 0) {
  console.error(`\n${problems.length} problem(s):\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log("OK: every Done row cites an existing test file that names its ID.");
