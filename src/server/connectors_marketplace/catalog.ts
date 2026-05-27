export interface MarketplaceEntry {
  id: string;                        // "github" | "notion" | "stripe" | ...
  name: string;                      // "GitHub"
  description: string;                // 1 phrase
  category: "dev"|"comms"|"data"|"productivity"|"media"|"search"|"business"|"automation";
  icon_url?: string;                 // emoji ou URL (ou fallback initiales)
  auth_type: "api_key" | "oauth" | "mcp_url" | "browser_agent" | "native";
  auth_help_url?: string;            // ex: https://notion.so/my-integrations
  mcp_url?: string;                  // si MCP server officiel disponible
  mcp_transport?: "http" | "stdio";
  mcp_endpoint_template?: string;    // pour stdio template
  tools_preview: string[];           // 3-5 tool names indicatifs
  free_tier: boolean;
  status_already_native?: boolean;   // déjà natif dans boby (slack/telegram/pennylane/github composio)
  coming_soon?: boolean;             // backend pas wired — UI affiche "Bientôt", install bouton désactivé
  notes?: string;                    // info supplémentaire affichée dans la modal
}

export const MARKETPLACE: MarketplaceEntry[] = [
  // === DEV ===
  {
    id: "github",
    name: "GitHub",
    description: "Manage repositories, issues, and pull requests.",
    category: "dev",
    icon_url: "🐙",
    auth_type: "native",
    tools_preview: ["gh.list_repos", "gh.create_issue", "gh.merge_pr"],
    free_tier: true,
    status_already_native: true
  },
  {
    id: "gitlab",
    name: "GitLab",
    description: "DevOps platform for git-based version control.",
    category: "dev",
    icon_url: "🦊",
    auth_type: "mcp_url",
    mcp_url: "https://gitlab.com/mcp-server",
    mcp_transport: "http",
    tools_preview: ["gitlab.list_projects", "gitlab.create_merge_request"],
    free_tier: true
  },
  {
    id: "bitbucket",
    name: "Bitbucket",
    description: "Git repository management solution from Atlassian.",
    category: "dev",
    icon_url: "💙",
    auth_type: "mcp_url",
    mcp_url: "https://bitbucket.org/mcp-server",
    mcp_transport: "http",
    tools_preview: ["bitbucket.list_repos", "bitbucket.create_pull_request"],
    free_tier: true
  },
  {
    id: "vercel",
    name: "Vercel",
    description: "Deployment and hosting for frontend frameworks.",
    category: "dev",
    icon_url: "▲",
    auth_type: "mcp_url",
    mcp_url: "https://vercel.com/mcp",
    mcp_transport: "http",
    tools_preview: ["vercel.list_deployments", "vercel.create_deployment"],
    free_tier: true
  },
  {
    id: "netlify",
    name: "Netlify",
    description: "Platform for modern web development and deployment.",
    category: "dev",
    icon_url: "◈",
    auth_type: "mcp_url",
    mcp_url: "https://netlify.com/mcp",
    mcp_transport: "http",
    tools_preview: ["netlify.list_sites", "netlify.create_site"],
    free_tier: true
  },
  {
    id: "fly_io",
    name: "Fly.io",
    description: "Deploy app servers close to your users.",
    category: "dev",
    icon_url: "🎈",
    auth_type: "api_key",
    auth_help_url: "https://fly.io/docs/hands-on/auth-tokens/",
    tools_preview: ["fly.list_apps", "fly.deploy"],
    free_tier: true
  },
  {
    id: "railway",
    name: "Railway",
    description: "Infrastructure platform to deploy your apps.",
    category: "dev",
    icon_url: "🚂",
    auth_type: "api_key",
    auth_help_url: "https://docs.railway.app/develop/cli#authentication",
    tools_preview: ["railway.list_projects", "railway.deploy"],
    free_tier: true
  },
  {
    id: "supabase",
    name: "Supabase",
    description: "The open source Firebase alternative.",
    category: "dev",
    icon_url: "⚡",
    auth_type: "native",
    tools_preview: ["supabase.list_projects", "supabase.get_config"],
    free_tier: true,
    status_already_native: false // marked as pending in brief
  },

  // === COMMS ===
  {
    id: "slack",
    name: "Slack",
    description: "Team communication and collaboration platform.",
    category: "comms",
    icon_url: "💬",
    auth_type: "native",
    tools_preview: ["slack.post_message", "slack.list_channels"],
    free_tier: true,
    status_already_native: true
  },
  {
    id: "telegram",
    name: "Telegram",
    description: "Cloud-based mobile and desktop messaging app.",
    category: "comms",
    icon_url: "✈️",
    auth_type: "native",
    tools_preview: ["telegram.send_message"],
    free_tier: true,
    status_already_native: true
  },
  {
    id: "discord",
    name: "Discord",
    description: "Voice, video, and text communication service.",
    category: "comms",
    icon_url: "👾",
    auth_type: "api_key",
    auth_help_url: "https://discord.com/developers/applications",
    tools_preview: ["discord.send_message", "discord.list_guilds"],
    free_tier: true
  },
  {
    id: "gmail",
    name: "Gmail",
    description: "Free email service developed by Google.",
    category: "comms",
    icon_url: "📧",
    auth_type: "oauth",
    auth_help_url: "https://developers.google.com/gmail/api",
    tools_preview: ["gmail.list_messages", "gmail.send_email"],
    free_tier: true,
    coming_soon: true,
    notes: "Authentification Google OAuth en cours d'intégration."
  },
  {
    id: "sendgrid",
    name: "SendGrid",
    description: "Customer communication platform for transactional and marketing email.",
    category: "comms",
    icon_url: "✉️",
    auth_type: "api_key",
    auth_help_url: "https://app.sendgrid.com/settings/api_keys",
    tools_preview: ["sendgrid.send_email"],
    free_tier: true
  },

  // === PRODUCTIVITY ===
  {
    id: "notion",
    name: "Notion",
    description: "Connected workspace for wiki, docs & projects.",
    category: "productivity",
    icon_url: "📓",
    auth_type: "api_key",
    auth_help_url: "https://www.notion.so/my-integrations",
    tools_preview: ["notion.create_page", "notion.search_databases"],
    free_tier: true
  },
  {
    id: "linear",
    name: "Linear",
    description: "The issue tracking tool you'll actually enjoy using.",
    category: "productivity",
    icon_url: "📈",
    auth_type: "api_key",
    auth_help_url: "https://linear.app/settings/api",
    tools_preview: ["linear.create_issue", "linear.list_teams"],
    free_tier: true
  },
  {
    id: "jira",
    name: "Jira",
    description: "Issue tracking and agile project management.",
    category: "productivity",
    icon_url: "🟦",
    auth_type: "oauth",
    auth_help_url: "https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/",
    tools_preview: ["jira.create_issue", "jira.search_issues"],
    free_tier: true,
    coming_soon: true,
    notes: "Authentification Atlassian OAuth en cours d'intégration."
  },
  {
    id: "trello",
    name: "Trello",
    description: "Visual tool for empowering teams to manage projects.",
    category: "productivity",
    icon_url: "📋",
    auth_type: "api_key",
    auth_help_url: "https://trello.com/app-key",
    tools_preview: ["trello.list_boards", "trello.create_card"],
    free_tier: true
  },
  {
    id: "calendar",
    name: "Google Calendar",
    description: "Time-management and scheduling calendar service.",
    category: "productivity",
    icon_url: "📅",
    auth_type: "oauth",
    auth_help_url: "https://developers.google.com/calendar",
    tools_preview: ["calendar.list_events", "calendar.create_event"],
    free_tier: true,
    coming_soon: true,
    notes: "Authentification Google OAuth en cours d'intégration."
  },

  // === DATA ===
  {
    id: "postgres",
    name: "PostgreSQL",
    description: "Open source relational database.",
    category: "data",
    icon_url: "🐘",
    auth_type: "mcp_url",
    mcp_url: "npx @modelcontextprotocol/server-postgres",
    mcp_transport: "stdio",
    tools_preview: ["postgres.query", "postgres.list_tables"],
    free_tier: true
  },
  {
    id: "sqlite",
    name: "SQLite",
    description: "Small, fast, self-contained, high-reliability SQL database engine.",
    category: "data",
    icon_url: "🗄️",
    auth_type: "mcp_url",
    mcp_url: "npx @modelcontextprotocol/server-sqlite",
    mcp_transport: "stdio",
    tools_preview: ["sqlite.query", "sqlite.list_tables"],
    free_tier: true
  },
  {
    id: "turso",
    name: "Turso",
    description: "Edge database based on libSQL.",
    category: "data",
    icon_url: "🐦",
    auth_type: "api_key",
    auth_help_url: "https://turso.tech/app/settings/api-tokens",
    tools_preview: ["turso.list_databases", "turso.create_database"],
    free_tier: true
  },
  {
    id: "airtable",
    name: "Airtable",
    description: "Low-code platform for building collaborative apps.",
    category: "data",
    icon_url: "🧱",
    auth_type: "api_key",
    auth_help_url: "https://airtable.com/create/tokens",
    tools_preview: ["airtable.list_bases", "airtable.get_record"],
    free_tier: true
  },

  // === MEDIA ===
  {
    id: "higgsfield",
    name: "Higgsfield",
    description: "AI video + cinematic images via MCP officiel Higgsfield.",
    category: "media",
    icon_url: "🎬",
    auth_type: "mcp_url",
    auth_help_url: "https://higgsfield.ai/dashboard",
    mcp_url: "https://mcp.higgsfield.ai/mcp",
    mcp_transport: "http",
    tools_preview: ["higgsfield.generate_video", "higgsfield.generate_image"],
    free_tier: false,
    notes: "MCP server officiel Higgsfield. Sign in avec ton compte Higgsfield au moment de l'install (abo perso requis)."
  },
  {
    id: "runway",
    name: "Runway",
    description: "Gen-3 Alpha — text-to-video et image-to-video haut de gamme via MCP (abo).",
    category: "media",
    icon_url: "🎥",
    auth_type: "mcp_url",
    auth_help_url: "https://dev.runwayml.com/",
    mcp_transport: "http",
    tools_preview: ["runway.generate_video", "runway.image_to_video"],
    free_tier: false,
    notes: "Récupère l'endpoint MCP depuis ton account RunwayML (abo requis)."
  },
  {
    id: "fal",
    name: "fal.ai",
    description: "Generative media platform for developers.",
    category: "media",
    icon_url: "🎨",
    auth_type: "api_key",
    auth_help_url: "https://fal.ai/dashboard/keys",
    tools_preview: ["fal.image_to_image", "fal.text_to_image"],
    free_tier: true
  },
  {
    id: "midjourney",
    name: "Midjourney",
    description: "Generative artificial intelligence program and service.",
    category: "media",
    icon_url: "⛵",
    auth_type: "api_key",
    tools_preview: ["midjourney.imagine"],
    free_tier: false
  },
  {
    id: "elevenlabs",
    name: "ElevenLabs",
    description: "AI audio platform with life-like speech synthesis.",
    category: "media",
    icon_url: "🔊",
    auth_type: "api_key",
    auth_help_url: "https://elevenlabs.io/subscription",
    tools_preview: ["elevenlabs.text_to_speech"],
    free_tier: true
  },

  // === SEARCH ===
  {
    id: "tavily",
    name: "Tavily",
    description: "AI search engine optimized for LLMs.",
    category: "search",
    icon_url: "🔍",
    auth_type: "native",
    tools_preview: ["tavily.search"],
    free_tier: true,
    status_already_native: true
  },
  {
    id: "brave_search",
    name: "Brave Search",
    description: "Private, independent search engine.",
    category: "search",
    icon_url: "🦁",
    auth_type: "api_key",
    auth_help_url: "https://api.search.brave.com/app/dashboard",
    tools_preview: ["brave.search"],
    free_tier: true
  },
  {
    id: "perplexity",
    name: "Perplexity",
    description: "AI-powered search and answer engine.",
    category: "search",
    icon_url: "🌀",
    auth_type: "native",
    tools_preview: ["perplexity.search"],
    free_tier: true,
    status_already_native: true
  },
  {
    id: "exa",
    name: "Exa (Metaphor)",
    description: "Neural search engine for the web.",
    category: "search",
    icon_url: "🌟",
    auth_type: "api_key",
    auth_help_url: "https://dashboard.exa.ai/",
    tools_preview: ["exa.search"],
    free_tier: true
  },

  // === BUSINESS ===
  {
    id: "stripe",
    name: "Stripe",
    description: "Financial infrastructure for the internet.",
    category: "business",
    icon_url: "💳",
    auth_type: "api_key",
    auth_help_url: "https://dashboard.stripe.com/apikeys",
    tools_preview: ["stripe.list_customers", "stripe.create_charge"],
    free_tier: true
  },
  {
    id: "pennylane",
    name: "Pennylane",
    description: "Comptabilité et gestion financière pour entreprises.",
    category: "business",
    icon_url: "📊",
    auth_type: "native",
    tools_preview: ["pennylane.list_invoices", "pennylane.create_invoice"],
    free_tier: false,
    status_already_native: true
  },
  {
    id: "shopify",
    name: "Shopify",
    description: "E-commerce platform for online stores and retail point-of-sale systems.",
    category: "business",
    icon_url: "🛍️",
    auth_type: "api_key",
    auth_help_url: "https://shopify.dev/docs/apps/auth/admin-app-access-tokens",
    tools_preview: ["shopify.list_products", "shopify.get_order"],
    free_tier: true
  },
  {
    id: "hubspot",
    name: "HubSpot",
    description: "CRM platform for inbound marketing, sales, and service.",
    category: "business",
    icon_url: "🧡",
    auth_type: "oauth",
    auth_help_url: "https://developers.hubspot.com/docs/api/overview",
    tools_preview: ["hubspot.list_contacts", "hubspot.create_deal"],
    free_tier: true,
    coming_soon: true,
    notes: "Authentification HubSpot OAuth en cours d'intégration."
  },

  // === DEV TOOLS (sandboxes & agents, v0.97 wave 1) ===
  {
    id: "e2b_sandbox",
    name: "E2B Sandbox",
    description: "Sandbox cloud microVM jetable pour exécuter code Python/Node/Bash isolé.",
    category: "dev",
    icon_url: "📦",
    auth_type: "api_key",
    auth_help_url: "https://e2b.dev/dashboard?tab=keys",
    tools_preview: ["e2b.run_code", "e2b.upload_file", "e2b.list_files"],
    free_tier: true,
    notes: "Crée un compte E2B (free tier 1h CPU/mois) puis colle ta clé ci-dessous."
  },
  {
    id: "browser_agent",
    name: "Browser Agent (Stagehand)",
    description: "Agent web autonome via Browserbase + Stagehand pour navigation/scraping piloté par LLM.",
    category: "automation",
    icon_url: "🌐",
    auth_type: "api_key",
    auth_help_url: "https://www.browserbase.com/settings",
    tools_preview: ["browser.act", "browser.extract", "browser.observe"],
    free_tier: true,
    coming_soon: true,
    notes: "Nécessite 2 secrets (clé API + ID projet Browserbase). Formulaire 2 champs prévu en v0.97.2."
  },
  {
    id: "inngest",
    name: "Inngest (workflows durables)",
    description: "Moteur de workflows durables avec retry/cron/event-driven — résistant aux crashs serveur.",
    category: "automation",
    icon_url: "♾️",
    auth_type: "api_key",
    auth_help_url: "https://app.inngest.com/env/production/manage/signing-key",
    tools_preview: ["inngest.send_event", "inngest.list_runs"],
    free_tier: true,
    coming_soon: true,
    notes: "Intégration prévue Vague 2 (v0.98) — daemon workflows indestructible aux crashs."
  },

  // === AUTOMATION ===
  {
    id: "zapier",
    name: "Zapier",
    description: "Automation tool that connects your apps and services.",
    category: "automation",
    icon_url: "⚡",
    auth_type: "api_key",
    auth_help_url: "https://zapier.com/app/settings/details",
    tools_preview: ["zapier.list_actions", "zapier.execute_action"],
    free_tier: true
  },
  {
    id: "n8n",
    name: "n8n",
    description: "Workflow automation tool with fair-code license.",
    category: "automation",
    icon_url: "🐙",
    auth_type: "mcp_url",
    mcp_url: "http://localhost:5678/mcp",
    mcp_transport: "http",
    tools_preview: ["n8n.list_workflows", "n8n.trigger_workflow"],
    free_tier: true
  }
];

// PR-AUDIT-PRO P0.3 — Source de vérité unique : quels IDs de cartes api_key
// ont effectivement un adapter wired qui consomme la cred et expose des tools.
// Toute carte auth_type="api_key" dont l'id n'est PAS dans ce Set est
// considérée orpheline → exposée à l'UI comme coming_soon dynamiquement
// (cf. isApiKeyOrphan ci-dessous et la logique de status dans routes.ts).
//
// Quand on ajoute un nouvel adapter wired (e.g. notion, stripe), il suffit
// d'ajouter son id ici ET de wirer l'env var dans
// connectors_marketplace/routes.ts ADAPTER_ENV_VAR. La carte sort
// automatiquement de l'état orphelin sans devoir toucher au catalog.
export const WIRED_API_KEY_ADAPTERS = new Set<string>([
  "e2b_sandbox",
  "higgsfield",
  "tavily",
  "perplexity",
]);

/**
 * Une carte est "orpheline" si elle propose auth_type=api_key dans le
 * marketplace mais qu'aucun adapter ne sait quoi faire de la cred. Stocker
 * la cred sans adapter = faux positif UI ("installé" mais zero tool). Ces
 * cartes doivent être affichées en disabled (= coming_soon dynamique).
 *
 * Une carte explicitement coming_soon (e.g. browser_agent, inngest) n'est
 * PAS orpheline au sens de cette helper — elle a déjà son flag statique.
 */
export function isApiKeyOrphan(entry: MarketplaceEntry): boolean {
  if (entry.auth_type !== "api_key") return false;
  if (entry.coming_soon === true) return false;
  return !WIRED_API_KEY_ADAPTERS.has(entry.id);
}
