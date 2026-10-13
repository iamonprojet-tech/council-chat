/** Serializable run identity. Credentials are resolved separately at execution time. */
export type DriverIdentity =
  | { version: 1; provider: "cli"; model: string; executable: string }
  | { version: 1; provider: "openrouter"; model: string; endpoint: string }
  | { version: 1; provider: "simulation"; model: "simulation:local" };

export function parseDriverIdentity(raw: string | null): DriverIdentity | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (v?.version !== 1 || typeof v.model !== "string" || !v.model.trim()) return null;
    if (v.provider === "cli" && typeof v.executable === "string" && v.executable.trim()) return v;
    if (v.provider === "openrouter" && typeof v.endpoint === "string") {
      const endpoint = new URL(v.endpoint);
      if (v.endpoint === v.endpoint.trim() && endpoint.protocol === "https:" &&
          !endpoint.username && !endpoint.password && !endpoint.hash) return v;
    }
    if (v.provider === "simulation" && v.model === "simulation:local") return v;
  } catch { /* invalid stored configuration fails closed */ }
  return null;
}
