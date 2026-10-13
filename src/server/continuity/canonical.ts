import { createHash } from "node:crypto";

import { canonicalJson as workflowCanonicalJson } from "../workflows/proposal.ts";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

/** Locale-independent total order used anywhere ordering affects a hash. */
export function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/** Validate external values before using the repository canonical JSON encoder. */
export function assertJsonValue(value: unknown): asserts value is JsonValue {
  const seen = new WeakSet<object>();

  const visit = (current: unknown, path: string): void => {
    if (current === null || typeof current === "string" || typeof current === "boolean") return;
    if (typeof current === "number") {
      if (!Number.isFinite(current)) throw new Error(`JSON canonique: nombre non fini à ${path}`);
      return;
    }
    if (typeof current !== "object") {
      throw new Error(`JSON canonique: valeur non JSON à ${path}`);
    }
    if (seen.has(current)) throw new Error(`JSON canonique: cycle détecté à ${path}`);
    seen.add(current);
    if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i += 1) visit(current[i], `${path}[${i}]`);
    } else {
      const proto = Object.getPrototypeOf(current);
      if (proto !== Object.prototype && proto !== null) {
        throw new Error(`JSON canonique: objet non simple à ${path}`);
      }
      for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
        visit(child, `${path}.${key}`);
      }
    }
    seen.delete(current);
  };

  visit(value, "$");
}

/** Shared canonical encoder: validation here, ordering from workflows/proposal. */
export function canonicalJson(value: unknown): string {
  assertJsonValue(value);
  return workflowCanonicalJson(value);
}

export function sha256Canonical(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}
