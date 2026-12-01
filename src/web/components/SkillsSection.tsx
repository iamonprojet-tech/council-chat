// Spec 009 — Section « Skills » de la page Mémoire : liste filtrable par statut,
// badges provenance / flagged / épinglée / always, actions Activer · Archiver ·
// Restaurer · Épingler, détail en lecture (texte brut, jamais rendu en HTML),
// gates skills.* et rescan. Un seul <h1> sur la page : ici un <h2>.

import { useCallback, useEffect, useState } from "react";
import { BookOpen } from "lucide-react";

type SkillStatus = "draft" | "active" | "stale" | "archived" | "invalid";

type Skill = {
  name: string;
  description: string;
  status: SkillStatus;
  always_apply: boolean;
  user_invocable: boolean;
  pinned: boolean;
  flagged: boolean;
  invalid_reason: string | null;
  created_by: "user" | "agent";
  created_by_detail: string | null;
  version: number;
  inject_count: number;
  invoke_count: number;
  view_count: number;
  last_used_at: string | null;
  updated_at: string;
};

type SkillDetail = Skill & {
  content: string;
  references: string[];
  versions: Array<{ version: number; author: string; created_at: string }>;
};

type Settings = {
  enabled: boolean;
  agent_write_enabled: boolean;
  auto_archive_enabled: boolean;
  stale_after_days: number;
  archive_after_days: number;
};

const STATUSES: Array<"" | SkillStatus> = ["", "active", "stale", "draft", "archived", "invalid"];
const STATUS_LABEL: Record<string, string> = {
  "": "Tous", active: "Actives", stale: "Stale", draft: "Brouillons", archived: "Archivées", invalid: "Invalides",
};

async function call<T>(path: string, method: "GET" | "POST" = "GET", body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(path, { method, credentials: "include", headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(json.error ?? `HTTP ${r.status}`);
  return json;
}

export function SkillsSection(): React.ReactElement {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState<"" | SkillStatus>("");
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await call<{ skills: Skill[]; settings: Settings }>(`/api/skills${status ? `?status=${status}` : ""}`);
      setSkills(r.skills);
      setSettings(r.settings);
      setErr(null);
    } catch (e) {
      setErr(String(e));
    }
  }, [status]);

  useEffect(() => { void load(); }, [load]);

  const act = useCallback(async (path: string, body?: unknown) => {
    try {
      await call(path, "POST", body);
      await load();
      if (detail) setDetail(await call<{ skill: SkillDetail }>(`/api/skills/${detail.name}`).then((r) => r.skill).catch(() => null));
    } catch (e) {
      setErr(String(e));
    }
  }, [load, detail]);

  const open = useCallback(async (name: string) => {
    if (detail?.name === name) { setDetail(null); return; }
    try {
      const r = await call<{ skill: SkillDetail }>(`/api/skills/${name}`);
      setDetail(r.skill);
    } catch (e) {
      setErr(String(e));
    }
  }, [detail]);

  const toggle = (key: keyof Settings): void => {
    if (!settings) return;
    void act("/api/skills/settings", { [key]: !settings[key] });
  };

  return (
    <section style={{ marginTop: 32 }} aria-labelledby="skills-title">
      <h2 id="skills-title" style={{ fontSize: 14, fontWeight: 600, marginBottom: 8, display: "flex", alignItems: "center", gap: 8 }}>
        <BookOpen size={15} strokeWidth={1.75} aria-hidden="true" /> Savoir-faire
        <span style={{ color: "var(--muted)", fontWeight: 400 }}>· procédures d'instance (SKILL.md), injectées via alwaysApply ou $nom</span>
      </h2>

      {err && <div role="alert" style={{ color: "var(--red)", fontSize: 12, marginBottom: 8 }}>{err}</div>}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12, fontSize: 12 }}>
        {settings && (
          <>
            <button type="button" style={chip(settings.enabled)} onClick={() => toggle("enabled")} aria-pressed={settings.enabled}>
              Injection {settings.enabled ? "ON" : "OFF"}
            </button>
            <button type="button" style={chip(settings.agent_write_enabled)} onClick={() => toggle("agent_write_enabled")} aria-pressed={settings.agent_write_enabled}>
              Écriture agents {settings.agent_write_enabled ? "ON" : "OFF"}
            </button>
            <button type="button" style={chip(settings.auto_archive_enabled)} onClick={() => toggle("auto_archive_enabled")} aria-pressed={settings.auto_archive_enabled}>
              Archivage auto {settings.auto_archive_enabled ? "ON" : "OFF"}
            </button>
            <span style={{ color: "var(--muted)" }}>stale {settings.stale_after_days} j · archive {settings.archive_after_days} j</span>
          </>
        )}
        <select aria-label="Filtrer les skills par statut" value={status} onChange={(e) => setStatus(e.target.value as "" | SkillStatus)} style={select}>
          {STATUSES.map((s) => <option key={s || "all"} value={s}>{STATUS_LABEL[s]}</option>)}
        </select>
        <button type="button" style={btn} onClick={() => void act("/api/skills/rescan")}>Relire le dossier des savoir-faire</button>
      </div>

      {skills.length === 0 && (
        <p role="status" style={{ color: "var(--muted)", fontSize: 13 }}>
          Aucune skill{status ? ` « ${STATUS_LABEL[status]} »` : ""}. Dépose un dossier <code>data/skills/&lt;nom&gt;/SKILL.md</code> puis rescanne.
        </p>
      )}

      {skills.map((s) => (
        <div key={s.name} style={row}>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" onClick={() => void open(s.name)} style={nameBtn} aria-expanded={detail?.name === s.name}>
              ${s.name} <span style={{ color: "var(--muted)", fontWeight: 400 }}>v{s.version}</span>
            </button>
            <span style={badge(s.status)}>{s.status}</span>
            <span style={badge("muted")}>{s.created_by === "agent" ? `agent${s.created_by_detail ? ` · ${s.created_by_detail}` : ""}` : "fichier"}</span>
            {s.always_apply && <span style={badge("muted")}>always</span>}
            {!s.user_invocable && <span style={badge("muted")}>non invocable</span>}
            {s.pinned && <span style={badge("amber")}>épinglée</span>}
            {s.flagged && <span style={badge("red")}>flagged</span>}
            <span style={{ flex: 1 }} />
            {s.status !== "active" && s.status !== "invalid" && (
              <button type="button" style={btn} onClick={() => void act(`/api/skills/${s.name}/activate`)}>Activer</button>
            )}
            {s.status === "archived" && (
              <button type="button" style={btn} onClick={() => void act(`/api/skills/${s.name}/restore`)}>Restaurer</button>
            )}
            {s.status !== "archived" && s.status !== "invalid" && !s.pinned && (
              <button type="button" style={btn} onClick={() => void act(`/api/skills/${s.name}/archive`, { reason: "depuis le cockpit" })}>Archiver</button>
            )}
            <button type="button" style={btn} onClick={() => void act(`/api/skills/${s.name}/pin`, { pinned: !s.pinned })}>
              {s.pinned ? "Désépingler" : "Épingler"}
            </button>
          </div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>
            {s.description}
            {s.invalid_reason && <span style={{ color: "var(--red)" }}> — {s.invalid_reason}</span>}
            <span style={{ marginLeft: 8 }}>
              · injectée {s.inject_count}× · $ {s.invoke_count}× · vue {s.view_count}× · dernier usage {s.last_used_at ? new Date(s.last_used_at).toLocaleDateString("fr-FR") : "—"}
            </span>
          </div>
          {detail?.name === s.name && (
            <div style={{ marginTop: 10 }}>
              <pre style={pre}>{detail.content}</pre>
              <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>
                versions : {detail.versions.map((v) => `v${v.version} (${v.author}, ${new Date(v.created_at).toLocaleDateString("fr-FR")})`).join(" · ")}
                {detail.references.length > 0 && <> · références : {detail.references.join(", ")}</>}
              </div>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}

const row: React.CSSProperties = {
  background: "var(--panel)", border: "1px solid var(--border-soft)", padding: 10, borderRadius: 6, marginBottom: 8,
};
const nameBtn: React.CSSProperties = {
  background: "transparent", border: "none", color: "var(--text)", fontWeight: 600, fontSize: 14, cursor: "pointer", padding: 0,
};
const btn: React.CSSProperties = {
  background: "transparent", color: "var(--text)", border: "1px solid var(--border)", padding: "4px 10px", borderRadius: 6, fontSize: 12, cursor: "pointer",
};
const select: React.CSSProperties = {
  background: "var(--panel)", border: "1px solid var(--border)", color: "var(--text)", padding: "4px 8px", borderRadius: 6, fontSize: 12,
};
const pre: React.CSSProperties = {
  padding: 12, background: "var(--bg)", border: "1px solid var(--border-soft)", borderRadius: 4, color: "var(--text)",
  fontSize: 11, overflow: "auto", whiteSpace: "pre-wrap", maxHeight: 360, margin: 0,
};
function chip(on: boolean): React.CSSProperties {
  return { ...btn, borderColor: on ? "var(--green)" : "var(--border)", color: on ? "var(--green)" : "var(--muted)" };
}
function badge(kind: string): React.CSSProperties {
  const colors: Record<string, string> = {
    active: "var(--green)", stale: "var(--amber)", draft: "var(--accent)", archived: "var(--muted)", invalid: "var(--red)",
    amber: "var(--amber)", red: "var(--red)", muted: "var(--muted)",
  };
  const token = colors[kind] ?? "var(--muted)";
  return {
    background: `color-mix(in oklch, ${token} 18%, transparent)`, color: token,
    padding: "2px 6px", borderRadius: 3, fontSize: 10, fontWeight: 600, textTransform: "uppercase",
  };
}
