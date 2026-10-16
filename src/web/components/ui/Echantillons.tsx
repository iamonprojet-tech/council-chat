// Page d'échantillons interne (`/?echantillons`) : chaque primitive v3 dans ses
// états, en clair et en sombre. Sert aux mesures E2E et à la critique design.
import { Archive, Ellipsis, Inbox, Pencil, Plus, Settings, Trash2, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { confirm } from "../../lib/confirm.ts";
import { toast } from "../../lib/toasts.ts";

import { Badge } from "./badge.tsx";
import { Button, IconButton } from "./button.tsx";
import { ConfirmHost } from "./confirm-dialog.tsx";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "./dialog.tsx";
import { EmptyState } from "./empty-state.tsx";
import { ErrorState } from "./error-state.tsx";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger,
} from "./dropdown-menu.tsx";
import { Input } from "./input.tsx";
import { Kbd } from "./kbd.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.tsx";
import { SegmentedControl } from "./segmented-control.tsx";
import { Skeleton } from "./skeleton.tsx";
import { StatusDot } from "./status-dot.tsx";
import { Textarea } from "./textarea.tsx";
import { Toaster } from "./toaster.tsx";
import { TipProvider } from "./tooltip.tsx";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-3">
      <h2 className="text-section font-semibold text-ink-1">{title}</h2>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </section>
  );
}

export default function Echantillons() {
  const [dark, setDark] = useState(false);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<"tout" | "actions" | "questions">("tout");
  const [mode, setMode] = useState<"simple" | "expert">("simple");
  const [reponse, setReponse] = useState("");
  const saisie = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("v3");
    root.dataset.theme = dark ? "dark" : "light";
  }, [dark]);

  // Comme le fera l'écran du fil : la hauteur occupée en bas par la zone de saisie, pour les toasts.
  useEffect(() => {
    const el = saisie.current!;
    const root = document.documentElement;
    const publish = () => root.style.setProperty("--v3-saisie-h", `${Math.round(innerHeight - el.getBoundingClientRect().top)}px`);
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    addEventListener("resize", publish);
    return () => { observer.disconnect(); removeEventListener("resize", publish); root.style.removeProperty("--v3-saisie-h"); };
  }, []);

  return (
    <TipProvider>
    <main className="h-full overflow-auto bg-bg font-ui text-ui text-ink-1" data-echantillons>
      <div className="mx-auto! grid max-w-[960px] gap-8 p-8! pb-40!">
        <header className="flex items-center justify-between">
          <h1 className="text-title font-semibold">Primitives v3</h1>
          <Button onClick={() => setDark(!dark)}>{dark ? "Passer en thème clair" : "Passer en thème sombre"}</Button>
        </header>

        <Section title="Boutons">
          <Button variant="primary">Approuver</Button>
          <Button>Annuler</Button>
          <Button variant="quiet">Refuser</Button>
          <Button variant="text">Ouvrir les réglages</Button>
          <Button variant="danger">Supprimer</Button>
          <Button disabled variant="primary">Désactivé</Button>
          <Button size="sm"><Plus />Petit</Button>
          <Button size="lg" variant="primary">Grand</Button>
          <Button data-testid="bascule-chargement" onClick={() => setLoading(!loading)} variant="quiet">
            {loading ? "Arrêter le chargement" : "Simuler le chargement"}
          </Button>
          <Button data-testid="bouton-chargement" loading={loading} variant="primary">Enregistrer les réglages</Button>
        </Section>

        <Section title="Boutons à icône">
          <IconButton aria-label="Réglages" icon={<Settings />} size="sm" /><IconButton aria-label="Fermer" icon={<X />} />
          <IconButton aria-label="Nouvelle discussion" icon={<Plus />} variant="secondary" /><IconButton aria-label="Indisponible" disabled icon={<Plus />} />
        </Section>

        <Section title="Champs">
          <div className="grid w-[280px] gap-3">
            <Input aria-label="Nom" placeholder="Nom du projet" />
            <Input aria-label="Nom désactivé" disabled value="Désactivé" readOnly />
            <p className="text-meta text-ink-3" id="aide-adresse">Adresse de facturation du client.</p>
            <Input aria-describedby="aide-adresse" aria-label="Adresse" defaultValue="lefevre@" error="Cette adresse est incomplète." />
            <Textarea aria-label="Consigne" placeholder="Décrivez la tâche" />
            <Textarea aria-label="Consigne vide" error="Écrivez au moins une phrase." />
          </div>
        </Section>

        <Section title="Contrôle segmenté">
          <SegmentedControl
            aria-label="Filtre"
            onChange={setFilter}
            options={[{ id: "tout", label: "Tout" }, { id: "actions", label: "Actions" }, { id: "questions", label: "Questions" }]}
            value={filter}
          />
          <SegmentedControl aria-label="Mode" onChange={setMode} options={[{ id: "simple", label: "Simple" }, { id: "expert", label: "Expert" }]} value={mode} />
        </Section>

        <Section title="Badges, pastilles, touches">
          <Badge>brouillon</Badge><Badge tone="accent">à valider</Badge>
          <Badge tone="ok">envoyé</Badge><Badge tone="danger">échec</Badge>
          {(["running", "waiting", "unread", "paused", "error"] as const).map((s) => <StatusDot key={s} status={s} />)}
          <span className="inline-flex gap-1"><Kbd>⌘</Kbd><Kbd>K</Kbd></span><Kbd>Échap</Kbd>
        </Section>

        <Section title="Menus et panneaux">
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button>Actions</Button></DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuLabel>discussion</DropdownMenuLabel>
              <DropdownMenuItem><Pencil />Renommer<DropdownMenuShortcut>F2</DropdownMenuShortcut></DropdownMenuItem>
              <DropdownMenuItem><Archive />Archiver</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem tone="danger"><Trash2 />Supprimer</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><IconButton aria-label="Plus d'actions" icon={<Ellipsis />} /></DropdownMenuTrigger>
            <DropdownMenuContent><DropdownMenuItem><Archive />Archiver</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>
          <Popover>
            <PopoverTrigger asChild><Button>Choisir les IA</Button></PopoverTrigger>
            <PopoverContent><p className="text-meta text-ink-3">Claude, Gemini et Kimi répondront à la prochaine demande.</p></PopoverContent>
          </Popover>
        </Section>

        <Section title="Dialogues">
          <Dialog>
            <DialogTrigger asChild><Button>Renommer</Button></DialogTrigger>
            <DialogContent>
              <DialogTitle>Renommer « Devis Lefèvre »</DialogTitle>
              <DialogDescription>Le nouveau nom s'affiche dans la liste des discussions.</DialogDescription>
              <Input aria-label="Nouveau nom" className="mt-4!" defaultValue="Devis Lefèvre" />
              <DialogFooter>
                <DialogClose asChild><Button variant="quiet">Annuler</Button></DialogClose>
                <DialogClose asChild><Button variant="primary">Renommer</Button></DialogClose>
              </DialogFooter>
              <DialogClose asChild><IconButton aria-label="Fermer le dialogue" className="absolute! top-3 right-3" icon={<X />} size="sm" /></DialogClose>
            </DialogContent>
          </Dialog>
          <Button onClick={async () => {
            const oui = await confirm({ title: "Archiver « Devis Lefèvre » ?", description: "La discussion quitte la liste ; elle reste dans les archives.", confirmLabel: "Archiver" });
            setReponse(oui ? "Discussion archivée." : "Archivage annulé.");
          }}>Archiver</Button>
          <Button onClick={() => void confirm({
            title: "Envoyer la relance à M. Lefèvre ?", description: "Le message part tout de suite.", confirmLabel: "Envoyer", doneLabel: "Envoyée",
            onConfirm: () => new Promise((resolve) => setTimeout(resolve, 400)),
          })}>Envoyer la relance</Button>
          <Button onClick={() => void confirm({
            title: "Supprimer « Devis Lefèvre » ?", description: "La discussion et ses fichiers seront supprimés.", confirmLabel: "Supprimer", destructive: true,
            onConfirm: async () => { throw new Error("Le serveur ne répond pas. Réessayez dans un instant."); },
          })}>Supprimer (échec simulé)</Button>
          <span className="text-meta text-ink-3" data-testid="reponse">{reponse}</span>
        </Section>

        <Section title="Toasts">
          <Button onClick={() => toast({ tone: "success", text: "Relance envoyée.", action: { label: "Annuler", run: () => {} } })}>Afficher une réussite</Button>
          <Button onClick={() => toast({ tone: "error", text: "Codex ne répond pas." })}>Afficher une erreur</Button>
          <Button onClick={() => toast({ tone: "info", text: "Empreinte refusée : 9f729090ce26ef85a9c9405a21ddd32dec5c0667dba74d8221b074704214c8b9" })}>Afficher un message long</Button>
        </Section>

        <Section title="États">
          <div aria-busy className="grid w-[320px] gap-2" data-testid="squelette">
            {[0, 1].map((i) => (
              <div className="flex h-11 items-center gap-2" key={i}>
                <Skeleton className="size-6" />
                <div className="grid flex-1 gap-1.5"><Skeleton className="h-3 w-3/4" /><Skeleton className="h-2.5 w-1/2" /></div>
              </div>
            ))}
          </div>
          <EmptyState className="w-[320px]" description="Les demandes des IA arrivent ici, et sur Telegram si vous l'avez activé." icon={<Inbox />} title="Rien à valider.">
            <Button>Régler les notifications</Button>
          </EmptyState>
          <ErrorState className="w-[320px]" description="Votre question est gardée ; rien n'a été facturé." details="HTTP 504 après 30 s (codex, tâche 1842)" title="Codex ne répond pas.">
            <Button variant="primary">Réessayer</Button><Button>Choisir une autre IA</Button>
          </ErrorState>
        </Section>
      </div>
      <div className="fixed inset-x-0 bottom-0 grid justify-items-center bg-bg px-4! pt-2! pb-6!" data-zone-saisie ref={saisie}>
        <Textarea aria-label="Demande" className="w-full max-w-[720px]" placeholder="Relancer M. Lefèvre pour la facture F-2026-118" />
      </div>
    </main>
    <ConfirmHost />
    <Toaster />
    </TipProvider>
  );
}
