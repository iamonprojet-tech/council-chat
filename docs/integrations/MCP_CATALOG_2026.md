# MCP & Integration Catalog — mai 2026

Catalogue exhaustif des intégrations exposées via `/api/integrations` (PR-OMEGA PR-3, v0.88.0).
Sources : web search "[service] MCP server 2026 official" pour chaque entrée + docs officielles.

## Légende statut

| Statut | Signification |
|---|---|
| **live** | Client HTTP implémenté + test_endpoint fonctionnel + tools branchés sur gateway PR-1 |
| **wired** | Catalogue + creds slots + tools_registry hook prêts ; client à implémenter |
| **planned** | Identifié comme valuable mai 2026 ; hors scope nuit, en backlog |

## Architecture

Toutes les integrations partagent le même framework:
- **Credentials** : chiffrées AES-256-GCM via `tools_credentials` (PR-1 v0.86.0)
- **Audit** : kinds `integrations.creds.{stored,deleted}` + `integrations.test` + `integrations.invoke.*` dans `audit_events` (hash-chained)
- **Routes** : `GET /api/integrations`, `POST /api/integrations/:id/credentials`, `DELETE …`, `POST /api/integrations/:id/test`, `POST /api/integrations/:id/invoke`
- **Tools** : chaque tool exposé apparaît dans `/api/tools` (PR-1) avec `requires_confirm=true` pour monetary/irreversible
- **Discovery** : la PR-1 catalogue MCP discovery propose Shopify/Stripe/Slack/Gmail/Supabase/Notion/Linear/AWS/Postgres officiels, packagés npm — install via `/api/tools/install`

## Live (3)

### 1. Slack
- **Vendor** : Salesforce/Slack
- **Auth** : Bot Token `xoxb-…`
- **Docs** : https://api.slack.com/quickstart
- **Test endpoint** : `auth.test`
- **Tools** :
  - `slack.post_message` — POST chat.postMessage (channel + text + thread_ts?)
  - `slack.list_channels` — GET conversations.list

### 2. Telegram
- **Vendor** : Telegram
- **Auth** : Bot Token via @BotFather
- **Docs** : https://core.telegram.org/bots/api
- **Test endpoint** : `getMe`
- **Champs** : `bot_token` (requis), `default_chat_id` (optionnel — utilisé si chat_id absent de la requête)
- **Tools** :
  - `telegram.send_message`

### 3. Pennylane (compta FR)
- **Vendor** : Pennylane
- **Auth** : API Token (Settings → Public API)
- **Docs** : https://pennylane.readme.io/reference/getting-started-with-pennylane-api
- **Test endpoint** : `customer_invoices` (page 1)
- **Risque** : **high** (monetary)
- **Tools** :
  - `pennylane.list_invoices` (read)
  - `pennylane.create_draft_invoice` (**requires_confirm=true**)

## Wired (9 — clients à implémenter)

| ID | Vendor | Catégorie | Champs creds | Tools prévus |
|---|---|---|---|---|
| stripe | Stripe | business | `secret_key` | `list_customers`, `create_charge` (confirm) |
| shopify | Shopify | business | `shop_domain`, `admin_access_token` | `list_products`, `create_product` (confirm), `list_orders` |
| notion | Notion | business | `integration_token` | `search`, `create_page` (confirm) |
| linear | Linear | business | `api_key` | `list_issues`, `create_issue` |
| gmail | Google | comms | OAuth (refresh_token + client_id + client_secret) | `search`, `send` (confirm) |
| supabase | Supabase | data | `project_url`, `service_role_key` | `select`, `upsert` (confirm) |
| aws | Amazon | infra | `access_key_id`, `secret_access_key`, `region` | `s3_list_buckets`, `s3_get_object` |
| indy | Indy | business | `api_token` | `list_transactions` |
| sp_api | Amazon | business | LWA refresh_token + client_id + client_secret + role_arn | `list_orders` |

## Planned (catalogués)

| ID | Vendor | Notes mai 2026 |
|---|---|---|
| paypal | PayPal | MCP officiel disponible ; OAuth 2.0 |
| google_ads | Google | Developer Token + OAuth flow |
| meta_ads | Meta | Access Token long-lived (Marketing API) |
| airtable | Airtable | Personal Access Token (PAT) |

## MCPs npm officiels disponibles (discovery)

Le catalogue `discovery.ts` (PR-1) expose 18 candidats installables via `/api/tools/install` :
- `@modelcontextprotocol/server-slack`
- `@modelcontextprotocol/server-postgres`
- `@modelcontextprotocol/server-git`
- `@modelcontextprotocol/server-memory`
- `@shopify/storefront-mcp`
- `@shopify/admin-mcp`
- `@notionhq/notion-mcp-server`
- `@linear/mcp-server`
- `@google/gmail-mcp`
- `@supabase/mcp`
- `@awslabs/mcp`
- `@paypal/mcp-server`
- `prisma`
- ContextForge IBM (Python, deployment alternatif si on bascule)
- Stripe Remote MCP (`mcp.stripe.com`, sans install)

**Garde-fou install** : typosquatting check (levenshtein vs LEGIT_NPM whitelist), license check (OSI-approved only), stars + last commit (warning si peu maintenu), dry-run par défaut. Real install requiert `BOBY_GATEWAY_AUTO_INSTALL_ENABLED=1`.

## Cost estimates indicatifs (mai 2026)

| Service | Cost prévu |
|---|---|
| Slack | gratuit (API non facturée pour usage normal) |
| Telegram | gratuit |
| Pennylane | inclus dans abonnement |
| Stripe | gratuit + 1,4% + 0,25€/transaction |
| Shopify | inclus dans abonnement store |
| Notion | gratuit pour API |
| Linear | gratuit pour API |
| Gmail | gratuit (quota 1B units/jour) |
| Supabase | gratuit ≤ 500MB, sinon $25/mois |
| AWS | pay-as-you-go (cf. Cost Explorer) |
| Google Ads / Meta Ads | gratuit pour API, mais spend = direct |
| Amazon SP-API | gratuit |

## Sécurité

- Master key gateway dans `settings('gateway.master_key')` ou env `BOBY_GATEWAY_KEY` (32 bytes hex)
- Aucun credential plaintext en DB ni en log ni en audit
- Tools marqués `monetary` ou `irreversible` → confirmation Bibi obligatoire via `/api/tools/confirm` (TTL 15min, args HMAC-SHA256 signés)
- Rate limit 60 req/min/(user, tool) par défaut (PR-1 policy.ts)
- Tous les appels HTTP : timeout 15-20s, AbortSignal, error non-fatal

## Roadmap (post-nuit)

- PR-3.1 : implémenter clients HTTP pour les 9 "wired"
- PR-3.2 : OAuth flow UI (popup + callback `/api/integrations/oauth/callback`)
- PR-3.3 : sandbox mode toggle (test mode pour Stripe/Shopify/PayPal)
- PR-3.4 : UI React `/integrations` avec cards + edit modals + test button + status badges
- PR-3.5 : Migrer Slack/Notion/Linear vers MCP officiel npm (via discovery + install)
