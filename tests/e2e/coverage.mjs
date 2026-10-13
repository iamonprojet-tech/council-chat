import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function assertCompatible(current, incoming, filename) {
  for (const key of ["statementMap", "fnMap", "branchMap"]) {
    if (JSON.stringify(current[key] ?? {}) !== JSON.stringify(incoming[key] ?? {})) {
      throw new Error(`cartes de couverture incompatibles pour ${filename}`);
    }
  }
}

function mergeScalarCounters(target, incoming) {
  for (const [id, hits] of Object.entries(incoming ?? {})) {
    target[id] = Number(target[id] ?? 0) + Number(hits);
  }
}

function mergeBranchCounters(target, incoming) {
  for (const [id, hits] of Object.entries(incoming ?? {})) {
    const current = target[id] ?? [];
    target[id] = hits.map((count, index) => Number(current[index] ?? 0) + Number(count));
  }
}

export function mergeIstanbulCoverage(base = {}, incoming = {}) {
  const merged = clone(base);
  for (const [filename, next] of Object.entries(incoming)) {
    if (!merged[filename]) {
      merged[filename] = clone(next);
      continue;
    }
    const current = merged[filename];
    assertCompatible(current, next, filename);
    mergeScalarCounters(current.s, next.s);
    mergeScalarCounters(current.f, next.f);
    mergeBranchCounters(current.b, next.b);
  }
  return merged;
}

export function persistIstanbulCoverage(destination, coverage) {
  if (!destination || !coverage || Object.keys(coverage).length === 0) return;
  let existing = {};
  try {
    existing = JSON.parse(readFileSync(destination, "utf8"));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const merged = mergeIstanbulCoverage(existing, coverage);
  mkdirSync(dirname(destination), { recursive: true });
  const temporary = `${destination}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(merged)}\n`, { mode: 0o600 });
  renameSync(temporary, destination);
}
