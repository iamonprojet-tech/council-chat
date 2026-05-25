import React, { useEffect, useState } from "react";
import { api } from "../lib/api.ts";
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
  Clock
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
  coming_soon?: boolean;
  notes?: string;
}

const CATEGORIES = [
  { id: "all", label: "All Connectors" },
  { id: "dev", label: "Development" },
  { id: "comms", label: "Communication" },
  { id: "productivity", label: "Productivity" },
  { id: "data", label: "Data & Storage" },
  { id: "media", label: "Media & AI" },
  { id: "search", label: "Search" },
  { id: "business", label: "Business" },
  { id: "automation", label: "Automation" },
];

export function ConnectorsMarketplace(): React.ReactElement {
  const [marketplace, setMarketplace] = useState<MarketplaceEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<MarketplaceEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [formData, setFormData] = useState({ api_key: "", mcp_url: "" });

  const fetchData = async () => {
    setLoading(true);
    try {
      const res = await api.marketplace();
      if (res.ok) {
        setMarketplace(res.marketplace);
      }
    } catch (e) {
      console.error("Failed to fetch marketplace:", e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  const handleInstall = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const res = await api.installMarketplaceConnector(selected.id, formData);
      if (res.ok) {
        setSelected(null);
        setFormData({ api_key: "", mcp_url: "" });
        fetchData();
      } else {
        alert("Installation failed: " + (res as any).error);
      }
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

  if (loading) return <div className="p-8 text-muted">Loading marketplace...</div>;

  return (
    <div className="connectors-marketplace p-6 max-w-6xl mx-auto space-y-8 overflow-y-auto h-full">
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2 text-text">
            <Globe className="text-accent" /> Connectors Marketplace
          </h1>
          <p className="text-muted text-sm">Discover and connect 30+ services to boost your council's capabilities.</p>
        </div>
        
        <div className="flex gap-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" size={16} />
            <input 
              className="bg-panel border border-border rounded-lg pl-10 pr-4 py-2 text-sm w-64 text-text"
              placeholder="Search connectors..."
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
        </div>
      </header>

      <nav className="flex gap-2 overflow-x-auto pb-2 scrollbar-hide">
        {CATEGORIES.map(cat => (
          <button
            key={cat.id}
            onClick={() => setFilter(cat.id)}
            className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all whitespace-nowrap border ${
              filter === cat.id 
                ? "bg-accent text-accent-foreground border-accent" 
                : "bg-panel border-border text-muted hover:border-text"
            }`}
          >
            {cat.label}
          </button>
        ))}
      </nav>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {filtered.map(item => (
          <div 
            key={item.id}
            onClick={() => setSelected(item)}
            className="group bg-panel border border-border rounded-2xl p-5 hover:border-accent/50 hover:shadow-xl hover:shadow-accent/5 transition-all cursor-pointer flex flex-col justify-between"
          >
            <div className="space-y-4">
              <div className="flex justify-between items-start">
                <div className="w-12 h-12 bg-cc-bg-deep rounded-xl flex items-center justify-center text-2xl shadow-inner border border-border-soft">
                  {item.icon_url?.startsWith('http') ? <img src={item.icon_url} alt={item.name} className="w-8 h-8 object-contain" /> : item.icon_url || item.name[0]}
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                    item.coming_soon ? 'bg-cc-bg-deep text-muted-dim border border-border-soft' :
                    item.status === 'ready' ? 'bg-green/10 text-green border border-green/20' :
                    item.status === 'pending' ? 'bg-amber/10 text-amber border border-amber/20' :
                    'bg-cc-bg-deep text-muted border border-border-soft'
                  }`}>
                    {item.coming_soon ? 'Bientôt' : item.status === 'ready' ? 'Configured' : item.status === 'pending' ? 'Pending' : 'Not Connected'}
                  </span>
                  {item.free_tier && !item.coming_soon && <span className="text-[9px] font-bold text-accent uppercase tracking-tighter">Free Tier</span>}
                </div>
              </div>
              
              <div>
                <h3 className="font-bold text-lg group-hover:text-accent transition-colors text-text">{item.name}</h3>
                <p className="text-xs text-muted line-clamp-2 mt-1">{item.description}</p>
              </div>

              <div className="flex flex-wrap gap-1">
                {item.tools_preview.slice(0, 3).map(tool => (
                  <code key={tool} className="text-[10px] bg-cc-bg-deep px-1.5 py-0.5 rounded text-muted-dim">{tool}</code>
                ))}
                {item.tools_preview.length > 3 && <span className="text-[10px] text-muted-dim">+{item.tools_preview.length - 3}</span>}
              </div>
            </div>

            <div className="mt-6 flex items-center justify-between">
              <span className="text-[10px] uppercase font-bold text-muted-dim tracking-widest">{item.category}</span>
              <div className={item.coming_soon ? "text-muted-dim" : "text-accent group-hover:translate-x-1 transition-transform"}>
                {item.coming_soon ? <Clock size={18} /> : item.status === 'ready' ? <CheckCircle2 size={18} /> : <PlusCircle size={18} />}
              </div>
            </div>
          </div>
        ))}
      </div>

      {selected && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-cc-bg-deep/90 backdrop-blur-md">
          <div className="bg-panel border border-border rounded-3xl w-full max-w-lg shadow-2xl overflow-hidden animate-in zoom-in duration-200">
            <div className="relative p-8 space-y-6">
              <button 
                onClick={() => setSelected(null)}
                className="absolute top-6 right-6 text-muted hover:text-text"
              >
                ✕
              </button>

              <div className="flex items-center gap-4">
                <div className="w-16 h-16 bg-cc-bg-deep rounded-2xl flex items-center justify-center text-4xl border border-border">
                   {selected.icon_url?.startsWith('http') ? <img src={selected.icon_url} alt={selected.name} className="w-10 h-10" /> : selected.icon_url}
                </div>
                <div>
                  <h2 className="text-2xl font-bold text-text">{selected.name}</h2>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted font-bold uppercase tracking-wider">{selected.category}</span>
                    <span className="text-muted">•</span>
                    <span className="text-xs text-muted flex items-center gap-1">
                      {selected.auth_type === 'api_key' && <><Lock size={12} /> API Key</>}
                      {selected.auth_type === 'oauth' && <><ShieldCheck size={12} /> OAuth 2.0</>}
                      {selected.auth_type === 'mcp_url' && <><Cpu size={12} /> MCP Server</>}
                      {selected.auth_type === 'native' && <><Zap size={12} /> Built-in</>}
                    </span>
                  </div>
                </div>
              </div>

              <p className="text-sm text-muted leading-relaxed">
                {selected.description}
              </p>

              <div className="bg-cc-bg-deep rounded-2xl p-4 border border-border-soft space-y-3">
                <h4 className="text-[10px] uppercase font-bold text-muted tracking-widest flex items-center gap-2">
                  <Filter size={10} /> Capability Preview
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
                <div className="bg-amber/5 border border-amber/20 rounded-xl px-3 py-2 text-xs text-amber/80">
                  {selected.notes}
                </div>
              )}

              <div className="space-y-4 pt-2">
                {selected.coming_soon ? (
                  <div className="p-6 bg-cc-bg-deep border border-border-soft rounded-2xl space-y-3 text-center">
                    <Clock className="mx-auto text-muted" size={32} />
                    <div className="font-bold text-muted">Bientôt disponible</div>
                    <p className="text-xs text-muted-dim leading-relaxed">
                      Le backend de ce connecteur n'est pas encore wired. Reviens à la prochaine version de boby.
                    </p>
                  </div>
                ) : selected.auth_type === 'native' ? (
                  <div className="p-4 bg-green/5 border border-green/20 rounded-2xl text-center space-y-2">
                    <CheckCircle2 className="mx-auto text-green" size={32} />
                    <div className="font-bold text-green">Connector is ready</div>
                    <p className="text-xs text-green/70">This service is already natively configured in Boby.</p>
                  </div>
                ) : selected.auth_type === 'api_key' ? (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <label className="text-xs font-bold text-muted uppercase flex justify-between">
                        API Key / Token
                        {selected.auth_help_url && (
                          <a href={selected.auth_help_url} target="_blank" rel="noreferrer" className="text-accent flex items-center gap-1 hover:underline">
                            Get key <ExternalLink size={10} />
                          </a>
                        )}
                      </label>
                      <input 
                        type="password"
                        autoFocus
                        className="w-full bg-cc-bg-deep border border-border rounded-xl p-3 text-sm focus:border-accent outline-none transition-colors text-text"
                        placeholder="sk-..."
                        value={formData.api_key}
                        onChange={e => setFormData({...formData, api_key: e.target.value})}
                      />
                    </div>
                    <button 
                      onClick={handleInstall}
                      disabled={busy || !formData.api_key}
                      className="w-full btn btn--primary py-3 rounded-xl font-bold flex items-center justify-center gap-2"
                    >
                      {busy ? "Saving..." : "Connect " + selected.name}
                    </button>
                  </div>
                ) : selected.auth_type === 'mcp_url' ? (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <label className="text-xs font-bold text-muted uppercase">MCP Endpoint / Command</label>
                      <input 
                        className="w-full bg-cc-bg-deep border border-border rounded-xl p-3 text-sm font-mono text-text"
                        value={formData.mcp_url || selected.mcp_url}
                        onChange={e => setFormData({...formData, mcp_url: e.target.value})}
                      />
                      <p className="text-[10px] text-muted italic">Transport: {selected.mcp_transport}</p>
                    </div>
                    <button 
                      onClick={handleInstall}
                      disabled={busy}
                      className="w-full btn btn--primary py-3 rounded-xl font-bold flex items-center justify-center gap-2"
                    >
                      {busy ? "Installing..." : "Install MCP Server"}
                    </button>
                  </div>
                ) : selected.auth_type === 'oauth' ? (
                  <div className="p-6 bg-amber/5 border border-amber/20 rounded-2xl space-y-4">
                    <div className="flex items-center gap-3 text-amber">
                      <ShieldCheck size={24} />
                      <div className="font-bold">OAuth 2.0 Notice</div>
                    </div>
                    <p className="text-xs text-amber/80 leading-relaxed">
                      OAuth requires a public Boby URL for redirect callbacks. 
                      For now, please use a Personal Access Token (PAT) via the standard API Key method if available.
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
                  <div className="p-6 bg-accent/5 border border-accent/20 rounded-2xl space-y-4 text-center">
                    <Cpu className="mx-auto text-accent" size={32} />
                    <div className="font-bold text-accent">Browser Agent Service</div>
                    <p className="text-xs text-accent/70 leading-relaxed">
                      This service has no public API. The council will interact with it using the autonomous browser agent. 
                      No initial configuration required.
                    </p>
                  </div>
                ) : null}
                
                <button 
                  onClick={() => setSelected(null)}
                  className="w-full text-xs text-muted hover:text-text py-2 transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
