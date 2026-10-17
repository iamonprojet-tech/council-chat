import { useEffect, useRef, useState } from "react";
import { api, type CodexConnectionResult } from "../lib/api.ts";
import type { ConnectorInfo } from "../lib/types.ts";

function connectionKey(state: CodexConnectionResult): string {
  if (typeof state.connection_generation !== "string" || state.connection_generation.length === 0) return "";
  return JSON.stringify([state.account, state.connection_generation, state.model, state.effort]);
}

export function CodexConnectionCard({ onTestOne }: { onTestOne: (id: string) => Promise<ConnectorInfo> }): React.ReactElement {
  const [state, setState] = useState<CodexConnectionResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [proof, setProof] = useState("");
  const mounted = useRef(false);
  const requestId = useRef(0);
  const accountKey = useRef("");

  const update = async (action: "status" | "start" | "reconnect" | "cancel") => {
    const id = ++requestId.current;
    setBusy(true);
    setError("");
    if (action !== "status") setProof("");
    try {
      const result = await (action === "start" || action === "reconnect" ? api.startCodexConnection(action === "reconnect") : action === "cancel" ? api.cancelCodexConnection() : api.codexConnection());
      if (!mounted.current || id !== requestId.current) return;
      if (result.ok !== true) { setState(null); setError(result.error ?? "État de connexion indisponible."); }
      else {
        const nextKey = connectionKey(result);
        if (nextKey !== accountKey.current) setProof("");
        accountKey.current = nextKey;
        setState(result);
      }
    } catch {
      if (mounted.current && id === requestId.current) { setState(null); setError("Le serveur ne répond pas. Actualisez pour retrouver la connexion."); }
    } finally {
      if (mounted.current && id === requestId.current) setBusy(false);
    }
  };

  useEffect(() => {
    mounted.current = true;
    void update("status");
    return () => { mounted.current = false; requestId.current++; };
  }, []);
  useEffect(() => {
    if (!state || state.phase !== "pending") return;
    const timer = setTimeout(() => { void update("status"); }, 2500);
    return () => clearTimeout(timer);
  }, [state]);

  const account = state ? state.account : null;
  const pending = state !== null && state.phase === "pending";
  const phaseText: Record<string, string> = {
    idle: "Connexion requise", pending: "Connexion en attente", connected: "Compte connecté",
    cancelled: "Connexion annulée", expired: "Code expiré — relancez la connexion",
    failed: "Connexion refusée — réessayez", busy: "Une connexion est ouverte dans une autre session Boby",
  };

  return (
    <section id="codex-connection" tabIndex={-1} aria-label="Mes IA" className="space-y-3" style={{ marginBottom: 28 }}>
      <h2 className="text-xl font-semibold">Mes IA</h2>
      <div className="card" style={{ padding: 18, border: "1px solid var(--border)", borderRadius: 12 }}>
        <h3 className="font-semibold">Codex · OpenAI</h3>
        <p className="note">Sur le serveur Boby · Connexion CLI personnelle</p>
        <div role="status" aria-live="polite" className="space-y-2" style={{ margin: "12px 0" }}>
          <p>{state ? phaseText[state.phase] : busy ? "Vérification de la connexion…" : "État non vérifié"}</p>
          {account && <p>{account.email ?? "Compte serveur"} · {account.type === "chatgpt" ? `ChatGPT${account.plan ? ` · ${account.plan}` : ""}` : account.type === "apiKey" ? "Clé API — facturation API" : "Amazon Bedrock — facturation fournisseur"}</p>}
          {state && <p className="note">Modèle configuré : {state.model} · Réflexion : {state.effort}</p>}
          {account && <p>{proof || "Réponse non vérifiée dans ce parcours."}</p>}
        </div>
        {pending && <div className="space-y-2" style={{ marginBottom: 12 }}>
          <p>Saisissez ce code dans ChatGPT : <strong>{state.userCode}</strong></p>
          <a className="btn btn--sm" href={state.verificationUrl} target="_blank" rel="noopener noreferrer">Ouvrir ChatGPT pour connecter</a>
          <p className="note">Ce code connecte votre compte au serveur Boby. La tentative expire automatiquement.</p>
        </div>}
        {error && <p role="alert" style={{ color: "var(--danger)", marginBottom: 12 }}>{error}</p>}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button className="btn btn--sm" disabled={busy} onClick={() => { void update("status"); }}>Actualiser la connexion</button>
          {pending ? <button className="btn btn--sm" disabled={busy} onClick={() => { void update("cancel"); }}>Annuler la connexion</button>
            : !account && <button className="btn btn--sm" disabled={busy || !state || state.phase === "busy"} onClick={() => { void update("start"); }}>Connecter Codex</button>}
          {account && <button className="btn btn--sm" disabled={busy} onClick={() => { void update("reconnect"); }}>Reconnecter Codex</button>}
          {account && <button className="btn btn--sm" disabled={busy} onClick={async () => {
            setBusy(true); setError(""); setProof("");
            const testedAccountKey = accountKey.current;
            try {
              const result = await onTestOne("codex");
              const current = await api.codexConnection();
              if (!mounted.current) return;
              if (current.ok !== true || !testedAccountKey || !connectionKey(current)) { setState(null); setError("La réponse ne peut pas être attribuée à un compte vérifié. Actualisez la connexion."); return; }
              accountKey.current = connectionKey(current);
              setState(current);
              if (testedAccountKey !== accountKey.current) { setProof("Compte modifié : relancez le test pour ce compte."); return; }
              const health = result.health;
              setProof(health && health.ok === true && health.inference_tested === true
                ? `Réponse vérifiée${health.tested_at ? ` le ${new Date(health.tested_at).toLocaleString("fr-FR")}` : ""}. Ce résultat décrit ce test.`
                : (health ? health.detail : undefined) ?? "Le test n'a pas confirmé de réponse.");
            } catch {
              if (mounted.current) setError("Test de réponse interrompu. Vous pouvez le relancer.");
            } finally { if (mounted.current) setBusy(false); }
          }}>Tester une réponse Codex</button>}
        </div>
        <p className="note" style={{ marginTop: 12 }}>Le test envoie une courte demande avec ce compte. Quota et coût exact non disponibles. Aucune bascule automatique vers une API.</p>
        <p className="note">Le compte CLI du serveur sert aussi à vos autres usages sur cette machine. La connexion de votre Mac est distincte.</p>
      </div>
    </section>
  );
}
