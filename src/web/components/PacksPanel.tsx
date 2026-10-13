// Spec 019 — écran « Packs » : ce que chaque pack métier installe (outils et
// statut de leurs CGU, skills, bot proposé désactivé, widgets), installation et
// désinstallation confirmées. La désinstallation archive, jamais ne supprime.

import React, { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api.ts";
import {
  errorText, installSummary, outilLine, resultMessage, skillStatusLabel, SKILLS_OFF_NOTE, uninstallSummary, widgetLabel,
  type Pack, type PacksList,
} from "../lib/packs.ts";
import { AppDialog } from "./AppDialog.tsx";
import { SkeletonList } from "./Skeleton.tsx";

type Pending = { pack: Pack; action: "install" | "uninstall" };

export function PacksPanel({ onOpenMemory }: { onOpenMemory: () => void }): React.ReactElement {
  const [list, setList] = useState<PacksList | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api.packs.list();
      if (r.ok === true) setList(r);
      else setErr(`Impossible de charger les packs : ${errorText(r)}`);
    } catch {
      setErr("Impossible de charger les packs : serveur injoignable");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function confirm(p: Pending): Promise<void> {
    setBusy(true);
    const what = p.action === "install" ? "Installation" : "Désinstallation";
    try {
      const r = await api.packs.act(p.pack.id, p.action);
      if (r.ok === true) {
        setNotice(resultMessage(r));
        setErr(null);
      } else setErr(`${what} impossible : ${errorText(r)}`);
      await load();
    } catch {
      setErr(`${what} impossible : serveur injoignable`);
    } finally {
      setBusy(false);
      setPending(null);
    }
  }

  return (
    <div className="cc-panel packs" aria-label="Packs">
      <h1 className="view-title">Packs</h1>
      <p className="packs__intro">Un pack installe d'un clic ce qu'il faut pour un métier. Rien n'est connecté ni allumé sans vous.</p>
      {err && <div className="wf-banner__err" role="alert">{err}</div>}
      <p className="packs__notice" role="status">{notice}</p>
      {list?.skills_injectees === false && (
        <div className="packs__warn">
          <p>{SKILLS_OFF_NOTE}</p>
          <button type="button" className="btn" onClick={onOpenMemory}>Ouvrir Mémoire</button>
        </div>
      )}
      {!list && !err && <SkeletonList rows={3} />}
      {list && !list.enabled && <p className="packs__empty">Les packs sont éteints : allumez « Packs métier » dans Réglages, Fonctions.</p>}
      {list?.enabled && list.packs.length === 0 && <p className="packs__empty">Aucun pack disponible pour l'instant.</p>}
      {list?.packs.map((p) => (
        <section key={p.id} className="packs__card" aria-labelledby={`pack-${p.id}`}>
          <div className="packs__head">
            <h2 id={`pack-${p.id}`}>{p.nom} <span className="packs__meta">{p.metier} · v{p.version}{p.installe ? " · installé" : ""}</span></h2>
            {p.installe
              ? <button type="button" className="btn packs__action" onClick={() => setPending({ pack: p, action: "uninstall" })}>Désinstaller</button>
              : <button type="button" className="btn btn--primary packs__action" onClick={() => setPending({ pack: p, action: "install" })}>Installer</button>}
          </div>
          <h3>Outils recommandés</h3>
          <ul>{p.outils.map((o) => <li key={o.id}><strong>{o.nom}</strong> : {outilLine(o)}</li>)}</ul>
          <h3>Skills</h3>
          <ul>{p.skills.map((s) => <li key={s.name}><strong>{s.name}</strong> : {skillStatusLabel(s.status)}</li>)}</ul>
          <h3>Bots proposés</h3>
          <ul>{p.bots_proposes.map((b) => <li key={b.id}><strong>{b.nom}</strong> : {b.description} Désactivé.</li>)}</ul>
          <h3>Tableau de bord prévu</h3>
          <ul>{p.tableau_de_bord.map((w) => <li key={w}>{widgetLabel(w)}</li>)}</ul>
        </section>
      ))}
      <AppDialog
        open={pending !== null}
        title={pending ? `${pending.action === "install" ? "Installer" : "Désinstaller"} le pack « ${pending.pack.nom} » ?` : ""}
        confirmLabel={pending?.action === "uninstall" ? "Désinstaller" : "Installer"}
        danger={pending?.action === "uninstall"}
        busy={busy}
        onConfirm={() => { if (pending) void confirm(pending); }}
        onCancel={() => setPending(null)}
      >
        <ul>{pending && (pending.action === "install" ? installSummary(pending.pack) : uninstallSummary()).map((l) => <li key={l}>{l}</li>)}</ul>
      </AppDialog>
    </div>
  );
}
