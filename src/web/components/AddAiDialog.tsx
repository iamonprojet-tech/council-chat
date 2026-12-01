// « Ajouter une IA » (Réglages, ou depuis le sélecteur d'IA du composer) : la liste des IA prises
// en charge avec leur état réel ; « Ajouter » montre la commande de connexion à lancer sur le serveur
// ou un champ pour coller une clé API (chiffrée côté serveur), puis un test réel dont le résultat s'écrit en clair.
import { useEffect, useRef, useState, type ReactElement } from "react";
import { Check, Copy } from "lucide-react";
import { confirm } from "../lib/confirm.ts";
import { api } from "../lib/api.ts";
import { errorMessage } from "../lib/api_error.ts";
import { connectorStatus } from "../lib/connector_status.ts";
import { CONNECTOR_PROVIDER } from "../lib/connector_providers.ts";
import { rowAction, testOutcome, type IaView } from "../lib/ia_add.ts";
import type { ConnectorInfo } from "../lib/types.ts";
import { AIAvatar } from "./PixelAvatar.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "./ui/dialog.tsx";
import { Input } from "./ui/input.tsx";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connectors: ConnectorInfo[];
  onTestOne: (id: string) => Promise<ConnectorInfo>;
  onOpenCodex: () => void;
}

function Command({ text }: { text: string }): ReactElement {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-2! flex items-center gap-2 rounded-md border border-line bg-fill-hover px-3! py-2!">
      <code className="min-w-0 flex-1 overflow-x-auto font-mono text-ui text-ink-1">{text}</code>
      <Button variant="quiet" size="sm" aria-label={`Copier la commande ${text}`} onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2_000); }, () => setCopied(false));
      }}>
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{copied ? "Copiée" : "Copier"}
      </Button>
      <span aria-live="polite" className="sr-only">{copied ? "Commande copiée" : ""}</span>
    </div>
  );
}

export function AddAiDialog(p: Props): ReactElement {
  const [ias, setIas] = useState<IaView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const openCodex = useRef(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const load = (): void => {
    api.iaCatalog().then((r) => { if (!alive.current) return; if (Array.isArray(r.ias)) { setIas(r.ias); setLoadError(null); } else setLoadError("le serveur n'a pas répondu comme prévu, réessayez dans un instant."); }, (e: unknown) => { if (alive.current) setLoadError(errorMessage(e)); });
  };
  useEffect(() => { if (p.open) { setCurrent(null); setKey(""); setOutcome(null); setProblem(null); load(); } }, [p.open]);

  const view = ias?.find((i) => i.id === current) ?? null;
  const info = (id: string): ConnectorInfo | undefined => p.connectors.find((c) => c.id === id);
  const name = (id: string): string => info(id)?.displayName ?? id;

  const test = async (id: string): Promise<void> => {
    setBusy(true);
    setOutcome(null);
    try { setOutcome(testOutcome(await p.onTestOne(id))); } catch (e) { setProblem(`Le test n'a pas pu se faire : ${errorMessage(e)}`); } finally { setBusy(false); }
  };
  const saveKey = async (id: string): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setOutcome(null);
    try {
      const r = await api.iaSaveKey(id, key.trim());
      if (!r.ok) { setProblem(r.error ?? "La clé n'a pas été enregistrée."); return; }
      setKey("");
      load();
      try { setOutcome(testOutcome(await p.onTestOne(id))); } catch (e) { setProblem(`Clé enregistrée, mais le test n'a pas pu se faire : ${errorMessage(e)}`); }
    } catch (e) { setProblem(errorMessage(e)); } finally { setBusy(false); }
  };
  const removeKey = async (view: IaView): Promise<void> => {
    await confirm({
      title: `Retirer la clé de ${name(view.id)} ?`,
      description: view.keyOnServer
        ? "La clé enregistrée dans boby sera supprimée. La clé définie sur le serveur reste utilisée ; ce retrait ne déconnecte pas cette IA."
        : "La clé enregistrée dans boby sera supprimée. Cette IA ne pourra plus répondre avec cette clé. La clé chez le fournisseur reste valide.",
      confirmLabel: "Retirer la clé", doneLabel: "Clé retirée", destructive: true,
      onConfirm: async () => {
        const result = await api.iaRemoveKey(view.id);
        if (result.ok !== true) throw new Error(result.error ?? "La clé n'a pas été retirée.");
        setKey(""); setProblem(null);
        setOutcome({ ok: true, text: `Clé enregistrée retirée pour ${name(view.id)}.${view.keyOnServer ? " La clé du serveur reste utilisée." : ""}` });
        load();
      },
    });
  };

  return (
    <Dialog open={p.open} onOpenChange={p.onOpenChange}>
      <DialogContent className="w-[min(560px,calc(100vw-32px))]!" onCloseAutoFocus={(event) => {
        if (openCodex.current) { event.preventDefault(); openCodex.current = false; p.onOpenCodex(); }
      }}>
        <DialogTitle>Ajouter une IA</DialogTitle>
        {!view ? (
          <>
            <DialogDescription>Choisissez l'IA à connecter. L'état affiché vient d'un vrai test de réponse.</DialogDescription>
            {loadError && <p role="alert" className="mt-3! mb-0! text-ui text-danger">La liste n'a pas pu être lue : {loadError}</p>}
            {!ias && !loadError && <p className="mt-3! mb-0! text-ui text-ink-3">Lecture de la liste…</p>}
            <ul className="mt-3! mb-0! flex list-none flex-col gap-1 p-0!" aria-label="IA prises en charge">
              {ias?.map((i) => {
                const c = info(i.id);
                const s = c ? connectorStatus(c) : null;
                return (
                  <li key={i.id} className="flex items-center gap-3 rounded-md px-2! py-1.5! hover:bg-fill-hover">
                    <span className="v2-avatar v2-avatar--20" aria-hidden="true"><AIAvatar id={i.id} /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-ui font-medium text-ink-1">{name(i.id)}</span>
                      <span className="block truncate text-meta text-ink-3">{CONNECTOR_PROVIDER[i.id] ?? ""}</span>
                    </span>
                    <span className={`shrink-0 text-meta ${s?.tone === "ok" ? "text-ink-1" : s?.tone === "bad" ? "text-danger" : "text-ink-3"}`}>{s?.label ?? "Pas encore vérifiée"}</span>
                    <Button size="sm" variant="secondary" aria-label={`${rowAction(c)} ${name(i.id)}`} onClick={() => { if (i.id === "codex") { openCodex.current = true; p.onOpenChange(false); return; } setCurrent(i.id); setKey(""); setOutcome(null); setProblem(null); }}>{rowAction(c)}</Button>
                  </li>
                );
              })}
            </ul>
            <DialogFooter><Button variant="primary" onClick={() => p.onOpenChange(false)}>Fermer</Button></DialogFooter>
          </>
        ) : (
          <>
            <DialogDescription>
              {view.method === "key" ? `${name(view.id)} se connecte avec une clé API.` : view.method === "login" ? `${name(view.id)} se connecte à votre compte, depuis le serveur qui héberge boby.` : `${name(view.id)} n'a besoin d'aucun compte.`}
            </DialogDescription>
            {view.method === "login" && view.loginCommand && (
              <>
                <p className="mt-3! mb-0! text-ui text-ink-2">La connexion de votre Mac ne connecte pas le serveur boby. Aucun pont local n’est disponible ici. Dans un terminal sur le serveur qui héberge boby, lancez :</p>
                <Command text={view.loginCommand} />
              </>
            )}
            {view.installCommand && (
              <>
                <p className="mt-3! mb-0! text-ui text-ink-2">Si l'outil n'est pas encore installé sur le serveur :</p>
                <Command text={view.installCommand} />
              </>
            )}
            {view.note && <p className="mt-3! mb-0! text-ui text-ink-2">{view.note}</p>}
            {view.method === "key" && (
              <div className="mt-3!">
                {view.keyOnServer && <p className="mt-0! mb-2! text-ui text-ink-2">Une clé est déjà définie sur le serveur : elle est utilisée en priorité.</p>}
                {view.keyStored && <p className="mt-0! mb-2! text-ui text-ink-2">Une clé est déjà enregistrée (chiffrée). Collez-en une autre pour la remplacer.</p>}
                <Input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder="Coller la clé API"
                  aria-label={`Coller la clé API de ${name(view.id)}`}
                />
                <p className="mt-1.5! mb-0! text-meta text-ink-3">La clé est chiffrée sur le serveur et n'est jamais réaffichée.</p>
              </div>
            )}
            {problem && <p role="alert" className="mt-3! mb-0! text-ui text-danger">{problem}</p>}
            {outcome && <p role="status" aria-live="polite" data-ok={outcome.ok} className={`mt-3! mb-0! text-ui ${outcome.ok ? "text-ink-1" : "text-danger"}`}>{outcome.text}</p>}
            <DialogFooter>
              <Button variant="quiet" disabled={busy} onClick={() => { setCurrent(null); setKey(""); }}>Retour</Button>
              {view.method === "key" && view.keyStored && <Button variant="danger" disabled={busy} onClick={() => void removeKey(view)}>Retirer la clé</Button>}
              {view.method === "key" ? (
                <Button variant="primary" loading={busy} disabled={key.trim() === ""} onClick={() => void saveKey(view.id)}>Enregistrer et tester</Button>
              ) : (
                <Button variant="primary" loading={busy} onClick={() => void test(view.id)}>{view.method === "login" ? "J'ai terminé, tester" : "Tester"}</Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
