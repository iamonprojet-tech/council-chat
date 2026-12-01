import React, { useEffect, useRef, useState } from "react";
import { api } from "../lib/api.ts";
import { errorMessage, formatApiError } from "../lib/api_error.ts";
import { legacyCredentialFields, serverManagedServiceNote } from "../lib/legacy_credential_fields.ts";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog.tsx";
import { splitCatalogue } from "../lib/catalogue.ts";
import { useModelStore } from "../store/modelStore.ts";
import { RegistrySearch } from "./RegistrySearch.tsx";
import { ADD_SERVICE_PREFILL } from "../lib/connect_service.ts";
import {
  Search,
  ExternalLink,
  CheckCircle2,
  PlusCircle,
  ShieldCheck,
  Cpu,
  Globe,
  Lock,
  Zap,
  Filter,
  Clock,
  X,
  AlertTriangle
} from "lucide-react";

export interface MarketplaceEntry {
  id: string;
  name: string;
  description: string;
  category: string;
  icon_url?: string;
  auth_type: "api_key" | "oauth" | "mcp_url" | "browser_agent" | "native";
  auth_help_url?: string;
  mcp_url?: string;
  mcp_transport?: "http" | "stdio";
  tools_preview: string[];
  free_tier: boolean;
  status: "ready" | "pending" | "not_installed" | "disabled";
  connectable?: boolean;
  coming_soon?: boolean;
  notes?: string;
  install_unavailable?: string;
}

const CATEGORIES = [
  { id: "all", label: "Tous" },
  { id: "dev", label: "Développement" },
  { id: "comms", label: "Communication" },
  { id: "productivity", label: "Productivité" },
  { id: "data", label: "Données & Stockage" },
  { id: "media", label: "Média & IA" },
  { id: "search", label: "Recherche" },
  { id: "business", label: "Business" },
  { id: "automation", label: "Automatisation" },
];
const categoryLabel = (id: string): string => CATEGORIES.find((c) => c.id === id)?.label ?? id;

export function ConnectorsMarketplace({ onOpenConnectors }: { onOpenConnectors: () => void }): React.ReactElement {
  const expert = useModelStore((st) => st.expert); // noms de code des outils : mode Expert seulement
  const [marketplace, setMarketplace] = useState<MarketplaceEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<MarketplaceEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [installErr, setInstallErr] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [formData, setFormData] = useState({ api_key: "", mcp_url: "" });
  const opener = useRef<HTMLButtonElement | null>(null);
  const closeDetail = () => {
    setSelected(null);
    setFormData({ api_key: "", mcp_url: "" });
    setInstallErr(null);
  };

  const fetchData = async () => {
    setLoading(true);
    try {
      const res = await api.marketplace();
      if (res.ok && Array.isArray(res.marketplace)) {
        setListError(null);
        setMarketplace(res.marketplace);
      } else {
        setListError(formatApiError("Liste du catalogue", {
          ...(res as { error?: string; httpStatus?: number }),
          error: (res as { error?: string }).error ?? "liste marketplace indisponible",
        }));
      }
    } catch (e) {
      setListError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  const handleInstall = async () => {
    if (!selected || selected.install_unavailable || selected.coming_soon || selected.auth_type === "native") return;
    setBusy(true);
    setInstallErr(null);
    try {
      const res = await api.installMarketplaceConnector(selected.id, formData);
      const adapterErr = (res as { adapter_error?: string }).adapter_error;
      const toolsInstalled = (res as { tools_installed?: number }).tools_installed ?? 0;
      const status = (res as { status?: string }).status;
      if (res.ok && !adapterErr && toolsInstalled > 0 && status === "ready") {
        closeDetail();
        fetchData();
      } else if (res.ok && !adapterErr && selected.auth_type !== "mcp_url") {
        closeDetail();
        fetchData();
      } else {
        const zeroTools = selected.auth_type === "mcp_url" && (toolsInstalled === 0 || status === "pending");
        const detail = adapterErr
          ?? (res as { error?: string }).error
          ?? (res as { message?: string }).message
          ?? (zeroTools
            ? "0 outil découvert — le connecteur reste PENDING. Vérifie l'endpoint MCP ou réessaie."
            : "échec de l'installation");
        setInstallErr(formatApiError(`Connexion ${selected.name}`, { ...res, error: detail }));
      }
    } catch (e) {
      setInstallErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const filtered = marketplace.filter(item => {
    const matchesFilter = filter === "all" || item.category === filter;
    const matchesSearch = item.name.toLowerCase().includes(search.toLowerCase()) ||
                         item.description.toLowerCase().includes(search.toLowerCase());
    return matchesFilter && matchesSearch;
  });
  const { available, unavailable } = splitCatalogue(filtered);

  if (loading) return <div className="p-8! text-muted">Chargement du catalogue…</div>;

  return (
    <div className="connectors-marketplace p-6! max-w-6xl mx-auto space-y-8 overflow-y-auto h-full">
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2 text-text">
            <Globe className="text-accent" /> Catalogue de connecteurs
          </h1>
          <p className="text-muted text-sm">Ce que boby sait brancher aujourd'hui. Les services seulement annoncés sont listés en bas, sans bouton.</p>
        </div>

        <div className="flex gap-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" size={16} />
            <input
              className="bg-panel border border-border rounded-lg pl-10! pr-4! py-2! text-sm w-64 text-text"
              type="search"
              aria-label="Rechercher un connecteur"
              placeholder="Rechercher un connecteur..."
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
        </div>
      </header>

      <RegistrySearch onNeedsKey={(url) => {
        try { sessionStorage.setItem(ADD_SERVICE_PREFILL, url); } catch { /* sans stockage : l'utilisateur colle l'adresse */ }
        onOpenConnectors();
      }} />

      <nav className="flex gap-2 overflow-x-auto pb-2! scrollbar-hide">
        {CATEGORIES.map(cat => (
          <button
            key={cat.id}
            onClick={() => setFilter(cat.id)}
            className={`px-4! py-1.5! rounded-full text-xs font-bold transition-all whitespace-nowrap border ${
              filter === cat.id
                ? "bg-accent text-accent-foreground border-accent"
                : "bg-panel border-border text-muted hover:border-text"
            }`}
          >
            {cat.label}
          </button>
        ))}
      </nav>

      {listError && (
        <div className="border rounded-xl px-4! py-3! text-sm" style={{ borderColor: "var(--danger)", color: "var(--danger)" }} role="alert">
          {listError}
        </div>
      )}
      {!listError && marketplace.length === 0 && (
        <div className="border border-dashed border-border rounded-xl p-10! text-center text-muted" role="status">
          Catalogue vide.
        </div>
      )}
      {!listError && marketplace.length > 0 && filtered.length > 0 && available.length === 0 && (
        <div className="border border-dashed border-border rounded-xl p-10! text-center text-muted" role="status">
          Aucun de ces services ne se branche depuis cet écran pour l'instant.
        </div>
      )}
      {!listError && marketplace.length > 0 && filtered.length === 0 && (
        <div className="border border-dashed border-border rounded-xl p-10! text-center text-muted" role="status">
          Aucun résultat pour cette recherche.
        </div>
      )}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {filter === "all" && search === "" && (
          <button
            type="button"
            onClick={onOpenConnectors}
            className="group bg-panel border border-border rounded-2xl p-5! hover:border-accent/50 transition-all cursor-pointer flex flex-col justify-between text-left"
          >
            <div className="space-y-4">
              <div className="w-12 h-12 bg-cc-bg-deep rounded-xl flex items-center justify-center text-2xl shadow-inner border border-border-soft"><Globe size={22} /></div>
              <div>
                <h3 className="font-bold text-lg group-hover:text-accent transition-colors text-text">Un outil par son adresse web</h3>
                <p className="text-xs text-muted mt-1!">Collez l'adresse d'un serveur d'outils : boby le vérifie, puis vos IA peuvent s'en servir après votre accord.</p>
              </div>
            </div>
            <div className="mt-6! flex items-center justify-between">
              <span className="text-[10px] uppercase font-bold text-muted-dim tracking-widest">Services connectés</span>
              <div className="text-accent group-hover:translate-x-1 transition-transform"><PlusCircle size={18} /></div>
            </div>
          </button>
        )}
        {available.map(item => (
          <button
            key={item.id}
            type="button"
            aria-label={`Ouvrir ${item.name}`}
            onClick={(event) => {
              opener.current = event.currentTarget;
              setFormData({ api_key: "", mcp_url: "" });
              setSelected(item);
              setInstallErr(null);
            }}
            className="group bg-panel border border-border rounded-2xl p-5! hover:border-accent/50 hover:shadow-xl hover:shadow-accent/5 transition-all cursor-pointer flex flex-col justify-between text-left"
          >
            <div className="space-y-4">
              <div className="flex justify-between items-start">
                <div className="w-12 h-12 bg-cc-bg-deep rounded-xl flex items-center justify-center text-2xl shadow-inner border border-border-soft">
                  {item.icon_url?.startsWith('http') ? <img src={item.icon_url} alt={item.name} className="w-8 h-8 object-contain" /> : item.icon_url || item.name[0]}
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className={`px-2! py-0.5! rounded text-[10px] font-bold uppercase tracking-wider ${
                    item.coming_soon ? 'bg-cc-bg-deep text-muted-dim border border-border-soft' :
                    item.status === 'ready' ? 'bg-green/10 text-green border border-green/20' :
                    item.status === 'pending' ? 'bg-amber/10 text-amber border border-amber/20' :
                    'bg-cc-bg-deep text-muted border border-border-soft'
                  }`}>
                    {item.coming_soon ? 'Bientôt' : item.install_unavailable ? 'Indisponible' : item.status === 'ready' ? 'Configuré' : item.status === 'pending' ? 'En attente' : 'Non connecté'}
                  </span>
                  {item.free_tier && !item.coming_soon && <span className="text-[9px] font-bold text-accent uppercase tracking-tighter">Gratuit</span>}
                </div>
              </div>

              <div>
                <h3 className="font-bold text-lg group-hover:text-accent transition-colors text-text">{item.name}</h3>
                <p className="text-xs text-muted line-clamp-2 mt-1!">{item.description}</p>
              </div>

              <div className="flex flex-wrap gap-1" hidden={!expert}>
                {item.tools_preview.slice(0, 3).map(tool => (
                  <code key={tool} className="text-[10px] bg-cc-bg-deep px-1.5! py-0.5! rounded text-muted-dim">{tool}</code>
                ))}
                {item.tools_preview.length > 3 && <span className="text-[10px] text-muted-dim">+{item.tools_preview.length - 3}</span>}
              </div>
            </div>

            <div className="mt-6! flex items-center justify-between">
              <span className="text-[10px] uppercase font-bold text-muted-dim tracking-widest">{categoryLabel(item.category)}</span>
              <div className={item.coming_soon ? "text-muted-dim" : "text-accent group-hover:translate-x-1 transition-transform"}>
                {item.coming_soon ? <Clock size={18} /> : item.status === 'ready' ? <CheckCircle2 size={18} /> : <PlusCircle size={18} />}
              </div>
            </div>
          </button>
        ))}
      </div>

      {unavailable.length > 0 && (
        <details className="border border-border-soft rounded-xl px-4! py-3!">
          <summary className="cursor-pointer text-sm font-bold text-muted">Pas encore disponible ({unavailable.length})</summary>
          <p className="text-xs text-muted mt-2!">Ces services sont prévus, mais ne peuvent pas être branchés depuis cet écran pour l'instant.</p>
          <ul className="flex flex-wrap gap-2 mt-3! list-none p-0!">
            {unavailable.map(item => (
              <li key={item.id} className="text-xs bg-cc-bg-deep border border-border-soft rounded px-2! py-1! text-muted">{item.name}</li>
            ))}
          </ul>
        </details>
      )}

      {selected && (
        <Dialog open onOpenChange={(open) => { if (!open) closeDetail(); }}>
          <DialogContent aria-modal="true" className="w-[min(512px,calc(100vw-32px))]! bg-panel border border-border"
            onCloseAutoFocus={(event) => { event.preventDefault(); opener.current?.focus(); }}>
            <div className="relative space-y-6">
              <button
                onClick={closeDetail}
                className="absolute top-0 right-0 text-muted hover:text-text"
                aria-label="Fermer"
              >
                <X size={18} />
              </button>

              <div className="flex items-center gap-4">
                <div className="w-16 h-16 bg-cc-bg-deep rounded-2xl flex items-center justify-center text-4xl border border-border">
                   {selected.icon_url?.startsWith('http') ? <img src={selected.icon_url} alt={selected.name} className="w-10 h-10" /> : selected.icon_url}
                </div>
                <div>
                  <DialogTitle>{selected.name}</DialogTitle>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted font-bold uppercase tracking-wider">{categoryLabel(selected.category)}</span>
                    <span className="text-muted">•</span>
                    <span className="text-xs text-muted flex items-center gap-1">
                      {selected.auth_type === 'api_key' && <><Lock size={12} /> Clé API</>}
                      {selected.auth_type === 'oauth' && <><ShieldCheck size={12} /> OAuth 2.0</>}
                      {selected.auth_type === 'mcp_url' && <><Cpu size={12} /> Serveur MCP</>}
                      {selected.auth_type === 'native' && <><Zap size={12} /> Natif</>}
                    </span>
                  </div>
                </div>
              </div>

              <DialogDescription>
                {selected.description}
              </DialogDescription>

              <div className="bg-cc-bg-deep rounded-2xl p-4! border border-border-soft space-y-3">
                <h4 className="text-[10px] uppercase font-bold text-muted tracking-widest flex items-center gap-2">
                  <Filter size={10} /> Aperçu des capacités
                </h4>
                <div className="grid grid-cols-2 gap-2">
                  {selected.tools_preview.map(tool => (
                    <div key={tool} className="flex items-center gap-2 text-xs">
                      <div className="w-1 h-1 bg-accent rounded-full" />
                      <span className="font-mono text-muted">{tool}</span>
                    </div>
                  ))}
                </div>
              </div>

              {selected.notes && (
                <div className="bg-amber/5 border border-amber/20 rounded-xl px-3! py-2! text-xs text-amber/80">
                  {selected.notes}
                </div>
              )}

              {installErr && (
                <div className="bg-red/5 border border-red/20 rounded-xl px-3! py-2! text-xs text-red flex items-center gap-2" role="alert">
                  <AlertTriangle size={14} /> {installErr}
                </div>
              )}

              <div className="space-y-4 pt-2!">
                {selected.coming_soon ? (
                  <div className="p-6! bg-cc-bg-deep border border-border-soft rounded-2xl space-y-3 text-center">
                    <Clock className="mx-auto text-muted" size={32} />
                    <div className="font-bold text-muted">Bientôt disponible</div>
                    <p className="text-xs text-muted-dim leading-relaxed">
                      Le backend de ce connecteur n'est pas encore raccordé. Reviens à la prochaine version de boby.
                    </p>
                  </div>
                ) : selected.install_unavailable ? (
                  <div className="p-4! bg-cc-bg-deep border border-border-soft rounded-2xl space-y-2" role="status">
                    <div className="font-bold text-muted">Indisponible</div>
                    <p className="text-xs text-muted">{selected.install_unavailable}</p>
                  </div>
                ) : selected.auth_type === 'native' ? (
                  <div className="p-4! bg-cc-bg-deep border border-border-soft rounded-2xl text-center space-y-2">
                    <div className="font-bold text-muted">
                      {selected.status === "ready"
                        ? "Natif vérifié"
                        : selected.status === "pending"
                          ? "En attente"
                          : "Natif non raccordé"}
                    </div>
                    {selected.status !== "ready" && (
                      <p className="text-xs text-muted-dim">Pas de sonde fournisseur vérifiée — ce n'est pas READY.</p>
                    )}
                    {legacyCredentialFields(selected.id).length > 0 ? (
                      <button className="btn btn--primary" onClick={onOpenConnectors}>Ouvrir les réglages de connexion</button>
                    ) : selected.id === "supabase" ? (
                      <p className="text-xs text-muted">Ce connecteur n'est pas encore raccordé. Aucune connexion disponible.</p>
                    ) : (
                      <p className="text-xs text-muted">Administré sur le serveur. {selected.id === "tavily"
                        ? "L'administrateur configure TAVILY_API_KEY."
                        : selected.id === "perplexity" ? "L'administrateur configure PERPLEXITY_API_KEY."
                          : serverManagedServiceNote(selected.id)}</p>
                    )}
                  </div>
                ) : selected.auth_type === 'api_key' ? (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <label className="text-xs font-bold text-muted uppercase flex justify-between">
                        Clé API / Token
                        {selected.auth_help_url && (
                          <a href={selected.auth_help_url} target="_blank" rel="noreferrer" className="text-accent flex items-center gap-1 hover:underline">
                            Obtenir une clé <ExternalLink size={10} />
                          </a>
                        )}
                      </label>
                      <input
                        type="password"
                        autoFocus
                        className="w-full bg-cc-bg-deep border border-border rounded-xl p-3! text-sm focus:border-accent outline-none transition-colors text-text"
                        placeholder="sk-..."
                        value={formData.api_key}
                        onChange={e => setFormData({...formData, api_key: e.target.value})}
                      />
                    </div>
                    <button
                      onClick={handleInstall}
                      disabled={busy || !formData.api_key.trim()}
                      className="w-full btn btn--primary py-3! rounded-xl font-bold flex items-center justify-center gap-2"
                    >
                      {busy ? "Enregistrement…" : "Connecter " + selected.name}
                    </button>
                  </div>
                ) : selected.auth_type === 'mcp_url' ? (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <label className="text-xs font-bold text-muted uppercase">Endpoint / Commande MCP</label>
                      <input
                        className="w-full bg-cc-bg-deep border border-border rounded-xl p-3! text-sm font-mono text-text"
                        value={formData.mcp_url || selected.mcp_url}
                        onChange={e => setFormData({...formData, mcp_url: e.target.value})}
                      />
                      <p className="text-[10px] text-muted italic">Transport: {selected.mcp_transport}</p>
                    </div>
                    <button
                      onClick={handleInstall}
                      disabled={busy}
                      className="w-full btn btn--primary py-3! rounded-xl font-bold flex items-center justify-center gap-2"
                    >
                      {busy ? "Installation…" : "Installer le serveur MCP"}
                    </button>
                  </div>
                ) : selected.auth_type === 'oauth' ? (
                  <div className="p-6! bg-amber/5 border border-amber/20 rounded-2xl space-y-4">
                    <div className="flex items-center gap-3 text-amber">
                      <ShieldCheck size={24} />
                      <div className="font-bold">Note OAuth 2.0</div>
                    </div>
                    <p className="text-xs text-amber/80 leading-relaxed">
                      OAuth nécessite une URL publique boby pour les callbacks de redirection.
                      En attendant, utilise un Personal Access Token (PAT) via la méthode Clé API si disponible.
                    </p>
                    {selected.auth_help_url && (
                      <a
                        href={selected.auth_help_url}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn--sm w-full flex items-center justify-center gap-2"
                      >
                        Documentation <ExternalLink size={12} />
                      </a>
                    )}
                  </div>
                ) : selected.auth_type === 'browser_agent' ? (
                  <div className="p-6! bg-accent/5 border border-accent/20 rounded-2xl space-y-4 text-center">
                    <Cpu className="mx-auto text-accent" size={32} />
                    <div className="font-bold text-accent">Service Browser Agent</div>
                    <p className="text-xs text-accent/70 leading-relaxed">
                      Ce service n'a pas d'API publique. Le conseil interagira via l'agent navigateur autonome.
                      Aucune configuration initiale requise.
                    </p>
                  </div>
                ) : null}

                <button
                  onClick={closeDetail}
                  className="w-full text-xs text-muted hover:text-text py-2! transition-colors"
                >
                  Annuler
                </button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
