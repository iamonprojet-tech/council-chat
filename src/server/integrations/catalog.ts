// PR-OMEGA PR-3 v0.88.0 — Catalogue des intégrations exposées via /api/integrations.
//
// Chaque entrée définit les credentials requis, les capabilities, et le statut
// d'implémentation. Les credentials sont stockés via tools_credentials (PR-1
// AES-256-GCM). Les invocations passent par la gateway PR-1 (audit + safety).
//
// Légende status :
//   - "live"    : client implémenté + testé
//   - "wired"   : creds + tools_registry hook prêts, client à implémenter
//   - "planned" : catalogué mais hors scope nuit

import type { ToolCategory } from "../mcp/gateway/tools_registry.ts";

export type IntegrationStatus = "live" | "wired" | "planned";

export interface CredentialField {
  name: string;                     // ex: "bot_token"
  display: string;                  // ex: "Slack Bot Token"
  hint?: string;                    // help text UI
  required: boolean;
  secret: boolean;                  // toggle pour password input
}

export interface IntegrationSpec {
  id: string;                       // ex: "slack"
  display_name: string;
  vendor: string;
  category: ToolCategory;
  description: string;
  capabilities: string[];           // ["external_write", "credential_required", ...]
  status: IntegrationStatus;
  risk_level: "low" | "medium" | "high";
  fields: CredentialField[];
  oauth_url?: string;               // si OAuth (sinon credentials raw)
  test_endpoint?: string;           // path utilisé par /api/integrations/test/:id
  docs_url?: string;
  /** Tools exposés au registry. */
  tools: { name: string; description: string; requires_confirm: boolean }[];
}

const SPECS: IntegrationSpec[] = [
  // === LIVE ===
  {
    id: "slack",
    display_name: "Slack",
    vendor: "Salesforce / Slack",
    category: "comms",
    description: "Envoi de messages + lecture canaux.",
    capabilities: ["external_write", "credential_required"],
    status: "live",
    risk_level: "medium",
    fields: [
      {
        name: "bot_token",
        display: "Bot Token (xoxb-…)",
        hint: "Créer une app Slack + scopes chat:write + canaux",
        required: true,
        secret: true,
      },
    ],
    test_endpoint: "auth.test",
    docs_url: "https://api.slack.com/quickstart",
    tools: [
      { name: "slack.post_message", description: "Poste un message dans un canal Slack.", requires_confirm: false },
      { name: "slack.list_channels", description: "Liste les canaux du workspace.", requires_confirm: false },
    ],
  },
  {
    id: "telegram",
    display_name: "Telegram",
    vendor: "Telegram",
    category: "comms",
    description: "Bot Telegram : envoyer un message à un chat connu.",
    capabilities: ["external_write", "credential_required"],
    status: "live",
    risk_level: "low",
    fields: [
      {
        name: "bot_token",
        display: "Bot Token (123456:ABC…)",
        hint: "@BotFather → /newbot → token affiché",
        required: true,
        secret: true,
      },
      {
        name: "default_chat_id",
        display: "Default chat_id (optionnel)",
        hint: "Si défini, sera utilisé quand chat_id absent de la requête",
        required: false,
        secret: false,
      },
    ],
    test_endpoint: "getMe",
    docs_url: "https://core.telegram.org/bots/api",
    tools: [
      { name: "telegram.send_message", description: "Envoie un message dans un chat Telegram.", requires_confirm: false },
    ],
  },
  {
    id: "pennylane",
    display_name: "Pennylane (compta FR)",
    vendor: "Pennylane",
    category: "business",
    description: "Comptabilité FR : factures, clients, transactions.",
    capabilities: ["external_read", "external_write", "credential_required", "monetary"],
    status: "live",
    risk_level: "high",
    fields: [
      {
        name: "api_token",
        display: "API Token",
        hint: "Settings → Public API → Token (scope read+write)",
        required: true,
        secret: true,
      },
    ],
    test_endpoint: "customer_invoices",
    docs_url: "https://pennylane.readme.io/reference/getting-started-with-pennylane-api",
    tools: [
      { name: "pennylane.list_invoices", description: "Liste les factures clients.", requires_confirm: false },
      { name: "pennylane.create_draft_invoice", description: "Crée une facture client en brouillon (requires_confirm=true).", requires_confirm: true },
    ],
  },

  // === WIRED (creds slots prêts, clients TODO) ===
  {
    id: "stripe",
    display_name: "Stripe",
    vendor: "Stripe",
    category: "business",
    description: "Paiements, abonnements, customers, refunds.",
    capabilities: ["external_write", "credential_required", "monetary"],
    status: "wired",
    risk_level: "high",
    fields: [
      { name: "secret_key", display: "Secret Key (sk_live_… ou sk_test_…)", required: true, secret: true },
    ],
    test_endpoint: "v1/balance",
    docs_url: "https://stripe.com/docs/api",
    tools: [
      { name: "stripe.list_customers", description: "Liste les customers.", requires_confirm: false },
      { name: "stripe.create_charge", description: "Crée un charge (requires_confirm=true).", requires_confirm: true },
    ],
  },
  {
    id: "shopify",
    display_name: "Shopify (Admin)",
    vendor: "Shopify",
    category: "business",
    description: "Shopify Admin : produits, commandes, inventaire, clients.",
    capabilities: ["external_write", "credential_required", "monetary"],
    status: "wired",
    risk_level: "high",
    fields: [
      { name: "shop_domain", display: "myshop.myshopify.com", required: true, secret: false },
      { name: "admin_access_token", display: "Admin Access Token (shpat_…)", required: true, secret: true },
    ],
    test_endpoint: "shop.json",
    docs_url: "https://shopify.dev/docs/api/admin",
    tools: [
      { name: "shopify.list_products", description: "Liste les produits du store.", requires_confirm: false },
      { name: "shopify.create_product", description: "Crée un produit (requires_confirm=true).", requires_confirm: true },
      { name: "shopify.list_orders", description: "Liste les commandes récentes.", requires_confirm: false },
    ],
  },
  {
    id: "notion",
    display_name: "Notion",
    vendor: "Notion",
    category: "business",
    description: "Pages, bases de données, search.",
    capabilities: ["external_read", "external_write", "credential_required"],
    status: "wired",
    risk_level: "medium",
    fields: [
      { name: "integration_token", display: "Internal Integration Token (secret_…)", required: true, secret: true },
    ],
    test_endpoint: "users/me",
    docs_url: "https://developers.notion.com",
    tools: [
      { name: "notion.search", description: "Recherche dans les pages/databases.", requires_confirm: false },
      { name: "notion.create_page", description: "Crée une page (requires_confirm=true).", requires_confirm: true },
    ],
  },
  {
    id: "linear",
    display_name: "Linear",
    vendor: "Linear",
    category: "business",
    description: "Issues, projects, cycles.",
    capabilities: ["external_read", "external_write", "credential_required"],
    status: "wired",
    risk_level: "medium",
    fields: [{ name: "api_key", display: "Personal API Key (lin_api_…)", required: true, secret: true }],
    test_endpoint: "viewer",
    docs_url: "https://developers.linear.app",
    tools: [
      { name: "linear.list_issues", description: "Liste les issues d'une équipe.", requires_confirm: false },
      { name: "linear.create_issue", description: "Crée une issue.", requires_confirm: false },
    ],
  },
  {
    id: "gmail",
    display_name: "Gmail",
    vendor: "Google",
    category: "comms",
    description: "Lecture, envoi, recherche, labels Gmail.",
    capabilities: ["external_read", "external_write", "credential_required"],
    status: "wired",
    risk_level: "medium",
    fields: [
      { name: "oauth_refresh_token", display: "OAuth Refresh Token", required: true, secret: true },
      { name: "oauth_client_id", display: "OAuth Client ID", required: true, secret: false },
      { name: "oauth_client_secret", display: "OAuth Client Secret", required: true, secret: true },
    ],
    oauth_url: "https://accounts.google.com/o/oauth2/v2/auth",
    test_endpoint: "users/me/profile",
    docs_url: "https://developers.google.com/gmail/api",
    tools: [
      { name: "gmail.search", description: "Recherche d'emails.", requires_confirm: false },
      { name: "gmail.send", description: "Envoie un email (requires_confirm=true).", requires_confirm: true },
    ],
  },
  {
    id: "supabase",
    display_name: "Supabase",
    vendor: "Supabase",
    category: "data",
    description: "Postgres + Storage + Auth, RLS-aware.",
    capabilities: ["external_read", "external_write", "credential_required"],
    status: "wired",
    risk_level: "medium",
    fields: [
      { name: "project_url", display: "Project URL", required: true, secret: false },
      { name: "service_role_key", display: "Service Role Key (admin)", required: true, secret: true },
    ],
    test_endpoint: "rest/v1/",
    docs_url: "https://supabase.com/docs",
    tools: [
      { name: "supabase.select", description: "SELECT REST sur une table.", requires_confirm: false },
      { name: "supabase.upsert", description: "UPSERT sur une table (requires_confirm pour prod).", requires_confirm: true },
    ],
  },
  {
    id: "aws",
    display_name: "AWS",
    vendor: "Amazon",
    category: "infra",
    description: "S3 / EC2 / Lambda / DynamoDB.",
    capabilities: ["external_read", "external_write", "credential_required", "monetary"],
    status: "wired",
    risk_level: "high",
    fields: [
      { name: "access_key_id", display: "AWS Access Key ID", required: true, secret: false },
      { name: "secret_access_key", display: "AWS Secret Access Key", required: true, secret: true },
      { name: "region", display: "Default region (eu-west-3)", required: true, secret: false },
    ],
    test_endpoint: "sts/get-caller-identity",
    docs_url: "https://docs.aws.amazon.com/sdkref/latest/guide/access.html",
    tools: [
      { name: "aws.s3_list_buckets", description: "Liste les buckets S3.", requires_confirm: false },
      { name: "aws.s3_get_object", description: "Lit un objet S3.", requires_confirm: false },
    ],
  },
  {
    id: "indy",
    display_name: "Indy (compta freelance FR)",
    vendor: "Indy",
    category: "business",
    description: "Compta freelance FR : URSSAF, TVA, livre comptable.",
    capabilities: ["external_read", "external_write", "credential_required", "monetary"],
    status: "wired",
    risk_level: "high",
    fields: [{ name: "api_token", display: "API Token Indy", required: true, secret: true }],
    test_endpoint: "v1/me",
    docs_url: "https://indy.fr/api",
    tools: [
      { name: "indy.list_transactions", description: "Liste les transactions.", requires_confirm: false },
    ],
  },
  {
    id: "sp_api",
    display_name: "Amazon SP-API",
    vendor: "Amazon",
    category: "business",
    description: "Selling Partner API (commandes, inventaire, listings).",
    capabilities: ["external_read", "external_write", "credential_required", "monetary"],
    status: "wired",
    risk_level: "high",
    fields: [
      { name: "refresh_token", display: "LWA Refresh Token", required: true, secret: true },
      { name: "lwa_client_id", display: "LWA Client ID", required: true, secret: false },
      { name: "lwa_client_secret", display: "LWA Client Secret", required: true, secret: true },
      { name: "role_arn", display: "AWS IAM Role ARN", required: true, secret: false },
    ],
    test_endpoint: "marketplaceParticipations",
    docs_url: "https://developer-docs.amazon.com/sp-api",
    tools: [
      { name: "amazon.list_orders", description: "Liste les commandes Amazon récentes.", requires_confirm: false },
    ],
  },

  // === PLANNED (catalogués mais hors scope nuit) ===
  {
    id: "paypal",
    display_name: "PayPal",
    vendor: "PayPal",
    category: "business",
    description: "Paiements PayPal.",
    capabilities: ["external_write", "credential_required", "monetary"],
    status: "planned",
    risk_level: "high",
    fields: [
      { name: "client_id", display: "Client ID", required: true, secret: false },
      { name: "secret", display: "Secret", required: true, secret: true },
    ],
    docs_url: "https://developer.paypal.com",
    tools: [],
  },
  {
    id: "google_ads",
    display_name: "Google Ads",
    vendor: "Google",
    category: "business",
    description: "Campagnes, mots-clés, performances.",
    capabilities: ["external_write", "credential_required", "monetary"],
    status: "planned",
    risk_level: "high",
    fields: [{ name: "developer_token", display: "Developer Token", required: true, secret: true }],
    docs_url: "https://developers.google.com/google-ads/api/docs/start",
    tools: [],
  },
  {
    id: "meta_ads",
    display_name: "Meta Ads (Facebook/Instagram)",
    vendor: "Meta",
    category: "business",
    description: "Campagnes Facebook/Instagram.",
    capabilities: ["external_write", "credential_required", "monetary"],
    status: "planned",
    risk_level: "high",
    fields: [{ name: "access_token", display: "Access Token (long-lived)", required: true, secret: true }],
    docs_url: "https://developers.facebook.com/docs/marketing-apis",
    tools: [],
  },
  {
    id: "airtable",
    display_name: "Airtable",
    vendor: "Airtable",
    category: "data",
    description: "Bases, tables, records.",
    capabilities: ["external_read", "external_write", "credential_required"],
    status: "planned",
    risk_level: "medium",
    fields: [{ name: "personal_access_token", display: "Personal Access Token", required: true, secret: true }],
    docs_url: "https://airtable.com/developers/web/api",
    tools: [],
  },
];

export function listIntegrations(): IntegrationSpec[] {
  return SPECS.slice();
}

export function getIntegration(id: string): IntegrationSpec | null {
  return SPECS.find((s) => s.id === id) ?? null;
}
