PR-COMPOSIO-GENERIC — Adapter Composio générique (unlock ~250 SaaS d'un coup)
Branche: feat/pr-composio-generic (from main, après merge PR-V101 + PR-AUDIT-PRO P0)

PROBLÈME RÉSOLU
===============
Aujourd'hui boby a UN adapter Composio (composio_github.ts). Pour brancher
chaque nouveau SaaS (Slack, Notion, Vercel, Linear, Stripe, etc.) il faut
coder un nouvel adapter custom = ~2-4h par outil. Avec ~250 SaaS sur
Composio, c'est 500-1000h de dev incompatible avec la vision Bibi
"boby exécute n'importe quelle demande".

Demande explicite Bibi (session 27-mai) : "quel que soit la demande
qu'elle soit exécutée — comme Claude qui est déjà branché à Canva, Shopify,
Descript, Adobe, Google Drive sans extension browser ni consent par
action".

OBJECTIF
========
Un SEUL adapter `composio_generic` qui :
1. Accepte une Composio MCP URL pour n'importe quelle app (Slack, Notion,
   Vercel, ...)
2. Auto-discover ses tools via le protocole MCP standard (tools/list)
3. Route les calls génériquement vers Composio (forward HTTP JSON-RPC)
4. Tracking audit + safety hook intégrés (réutilise gateway/audit.ts)

Résultat : Bibi connecte 1 app dans le dashboard Composio (OAuth click,
côté Composio), copie l'URL MCP générée, paste dans boby UI marketplace
→ tous les tools de l'app accessibles depuis le council sans code boby.

ARCHITECTURE
============

NOUVEAU : src/server/mcp/gateway/adapters/composio_generic.ts
-------------------------------------------------------------
  export class ComposioGenericAdapter implements ToolAdapter {
    constructor(private appId: string, private mcpUrl: string) {}

    async connect({ COMPOSIO_API_KEY }): Promise<{ok, error?}>
      // POST mcpUrl tools/list pour valider la connexion
      // Retourne ok si le serveur répond + au moins 1 tool découvert

    async listTools(): Promise<ToolSpec[]>
      // POST mcpUrl tools/list
      // Map résultat MCP → ToolSpec interne boby
      // Cache 5 min (TTL Composio MCP)

    async call(toolId, args): Promise<ToolCallResult>
      // POST mcpUrl tools/call avec { name: toolId, arguments: args }
      // Forward erreurs Composio dans le format ToolCallResult
      // Retry 1× sur erreur 5xx (Composio peut throttle)
  }

NOUVEAU : src/server/mcp/marketplace/composio_apps.ts
-----------------------------------------------------
  Snapshot statique des ~250 apps Composio, format MarketplaceEntry :
    { id, name, description, category, icon_url, auth_type: "composio",
      composio_app_slug, free_tier }
  Source : scrap depuis https://composio.dev/integrations (à scripter)
  ou liste manuelle des top 50 pour MVP.

MODIFIÉ : src/server/connectors_marketplace/catalog.ts
------------------------------------------------------
  - Ajout du nouveau auth_type "composio" dans l'union
  - Helper isComposioApp(entry): boolean
  - Documentation : ces cartes sont actionnables si l'user a un compte
    Composio et obtient l'URL MCP via leur dashboard.

MODIFIÉ : src/server/connectors_marketplace/routes.ts
-----------------------------------------------------
  - Branche install pour auth_type="composio" :
    body = { composio_mcp_url, composio_api_key? }
    → instancie ComposioGenericAdapter(entry.id, body.composio_mcp_url)
    → adapter.connect() → si ok, register dans adapter_registry
    → discoverTools() pour peupler tools_registry

MODIFIÉ : src/server/mcp/gateway/adapter_registry.ts
----------------------------------------------------
  Permettre l'ajout dynamique d'un adapter à runtime (actuellement
  hardcodé). API : registerAdapter(id, adapterInstance).

MODIFIÉ : src/web/components/ConnectorsMarketplace.tsx
------------------------------------------------------
  Filtre par catégorie (déjà présent) + section "via Composio" pour les
  apps composio. Modal install demande l'URL MCP avec un lien
  vers https://app.composio.dev/integrations/<app_slug>.

TESTS
=====
- composio_generic.test.ts : unit (mock fetch sur l'URL Composio), tests
  connect / listTools / call / retry / error mapping
- routes.test.ts : integration test sur le flow install d'une carte
  Composio, vérifie qu'un adapter est bien registered et que les tools
  apparaissent dans tools_registry
- Smoke live test (optionnel, gated par COMPOSIO_TEST_MCP_URL env) : test
  end-to-end avec un vrai compte Composio Bibi

SÉCURITÉ
========
- ToutE call passe par gateway.ts → safety hook obligatoire (ASI01 check
  sur les args), audit chain, human_confirm pour les tools risk_level=high
- Les tools Composio héritent du risk_level défini dans le snapshot
  (e.g. stripe.create_charge = high, slack.list_channels = low)
- L'URL MCP Composio EST une cred (contient un token signé). Stockée
  encrypted dans credentials table, jamais loggée en clair

NON-OBJECTIFS
=============
- PAS de remplacement de l'adapter composio_github existant (peut migrer
  plus tard, ce PR ajoute le générique sans casser)
- PAS d'OAuth Composio côté boby (Composio gère l'OAuth des apps, boby
  juste consomme l'URL MCP que l'user copie)
- PAS de discovery automatique des apps disponibles (snapshot statique
  curaté pour MVP, automatisation possible plus tard)

PHASES D'EXÉCUTION (estimation totale : 1-2 jours)
==================================================
Phase 1 (3-4h) : ComposioGenericAdapter + tests unit
Phase 2 (2-3h) : Wiring routes.ts + adapter_registry dynamique
Phase 3 (2-3h) : UI marketplace + form install
Phase 4 (1-2h) : Snapshot top 30 apps Composio + smoke test live
Phase 5 (1h)   : Doc utilisateur (comment connecter une app via Composio)

PRÉREQUIS
=========
- Bibi a un compte Composio (gratuit pour quelques apps, payant pour usage
  pro). À confirmer.
- Au moins 1 app test (Slack le plus simple, gratuit tier basique)
- COMPOSIO_TEST_MCP_URL en .env pour le smoke test

VALIDATION FINALE
=================
- 1 app Composio (e.g. Notion) installable en < 2 min via UI
- Tools de cette app apparaissent dans le council
- Council peut appeler un tool (e.g. notion.search_pages) end-to-end
- Audit chain montre l'appel avec acteur, args, résultat
- Aucun adapter custom écrit pour Notion (preuve scalabilité)

ROI BUSINESS
============
Avant : ~2-4h dev par nouveau SaaS
Après : ~5 min par nouveau SaaS (paste URL Composio dans l'UI)
Gain sur 30 apps = ~120h dev économisées
Permet à boby d'exécuter "n'importe quelle demande" pour la majorité des
SaaS courants sans rouvrir d'éditeur.
