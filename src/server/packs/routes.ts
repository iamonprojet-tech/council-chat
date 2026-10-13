// Spec 019 PR 2 — routes des packs métier sous la gate `packs.enabled` (OFF par défaut).
// Aperçu : outils recommandés (statut CGU du catalogue), skills, bots proposés désactivés.

import type { FastifyInstance } from "fastify";
import { getSetting, insertAuditEvent, setSetting } from "../db.ts";
import { isSkillsEnabled } from "../skills/config.ts";
import { getSkill } from "../skills/store.ts";
import { catalogueFusionne } from "../tools_catalog/load.ts";
import { desinstallerPack, installerPack, lireInstallation } from "./install.ts";
import { chargerPacks } from "./manifest.ts";

export function isPacksEnabled(): boolean {
  const v = getSetting("packs.enabled");
  return v === "true" || v === "1";
}

function apercu() {
  const catalogue = catalogueFusionne();
  return chargerPacks().map((p) => ({
    ...p,
    installe: lireInstallation(p.id) !== null,
    outils: p.outils_recommandes.map((id) => {
      const v = catalogue.find((c) => c.id === id)!;
      return { id, nom: v.nom, cgu: v.cgu, qualifie: v.qualifie, remplacant_natif: v.entree?.remplacant_natif ?? null };
    }),
    skills: p.skills.map((name) => ({ name, status: getSkill(name)?.status ?? "absente" })),
    bots_proposes: p.bots_proposes.map((b) => ({ ...b, etat: "desactive" })),
  }));
}

export function registerPacksRoutes(app: FastifyInstance): void {
  app.get("/api/packs", async () => {
    if (!isPacksEnabled()) return { ok: true, enabled: false, packs: [] };
    return { ok: true, enabled: true, skills_injectees: isSkillsEnabled(), packs: apercu() };
  });

  app.post("/api/packs/enabled", async (req, reply) => {
    const b = (req.body ?? {}) as { enabled?: unknown };
    if (typeof b.enabled !== "boolean") return reply.code(400).send({ ok: false, error: "champ 'enabled' (boolean) requis" });
    setSetting("packs.enabled", b.enabled ? "true" : "false");
    insertAuditEvent("packs.enabled", "user", { enabled: b.enabled });
    return { ok: true, enabled: isPacksEnabled() };
  });

  app.post<{ Params: { id: string; action: string } }>("/api/packs/:id/:action", async (req, reply) => {
    const { id, action } = req.params;
    if (action !== "install" && action !== "uninstall") return reply.code(404).send({ ok: false, error: "action inconnue" });
    if (!isPacksEnabled()) return reply.code(403).send({ ok: false, error: "packs désactivés (packs.enabled)" });
    const pack = chargerPacks().find((p) => p.id === id);
    if (!pack) return reply.code(404).send({ ok: false, error: "pack inconnu" });
    const r = action === "install" ? installerPack(pack) : desinstallerPack(id);
    return r.ok ? r : reply.code(action === "install" ? 422 : 409).send(r);
  });
}
