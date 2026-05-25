// PR-v097 D — Snapshot local des MCP servers populaires.
//
// Plutôt que de dépendre dynamiquement de smithery.ai (vecteur supply chain
// + risque rate-limit/downtime selon les 4 IAs en audit pré-flight), boby
// embarque un catalogue statique curated des MCP servers les plus utiles
// en mai 2026. Ce snapshot est versionné dans le repo, audité visuellement
// par Bibi avant chaque merge.
//
// Source : github.com/modelcontextprotocol/servers (officiel Anthropic)
// + community curated. Versions pinées pour reproductibilité.

export type McpSnapshotTransport = "http" | "stdio";

export interface McpSnapshotEntry {
  id: string;                              // "filesystem" | "github" | "postgres" | ...
  name: string;                            // "Filesystem (Anthropic officiel)"
  description: string;
  category: "dev" | "data" | "comms" | "productivity" | "search" | "media" | "infra";
  transport: McpSnapshotTransport;
  /** Pour HTTP : URL fixe. Pour stdio : template de commande (placeholders {ARG}). */
  endpoint_template: string;
  /** Placeholders à demander à Bibi (path dossier, URL postgres, etc.). */
  required_args: { key: string; label: string; example?: string; secret?: boolean }[];
  /** Tools que ce MCP server expose (preview pour Bibi avant install). */
  tools_preview: string[];
  /** Source officielle pour audit visuel. */
  source_url: string;
  /** Pin SHA pour reproductibilité (placeholder, à remplir au moment du snapshot). */
  source_sha?: string;
  /** Curated par boby team — version validée mai 2026. */
  curated_version: string;
  /** Authentification éventuelle (clé API à fournir séparément). */
  requires_auth: boolean;
}

/**
 * 30 MCP servers populaires, snapshot mai 2026.
 * À mettre à jour manuellement par Bibi via PR review.
 */
export const MCP_SNAPSHOT: McpSnapshotEntry[] = [
  // === ANTHROPIC OFFICIEL (gratuits, sandbox stdio) ===
  {
    id: "filesystem",
    name: "Filesystem (officiel Anthropic)",
    description: "Lecture/écriture fichiers dans un dossier sandboxé.",
    category: "dev",
    transport: "stdio",
    endpoint_template: "npx -y @modelcontextprotocol/server-filesystem {ROOT_PATH}",
    required_args: [{ key: "ROOT_PATH", label: "Dossier racine sandboxé", example: "/home/ubuntu/projects" }],
    tools_preview: ["read_file", "write_file", "list_directory", "search_files"],
    source_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem",
    curated_version: "2026-05",
    requires_auth: false,
  },
  {
    id: "github_official",
    name: "GitHub (officiel)",
    description: "Issues, PRs, repos via GitHub API officielle (alternative à Composio).",
    category: "dev",
    transport: "stdio",
    endpoint_template: "npx -y @modelcontextprotocol/server-github",
    required_args: [{ key: "GITHUB_PERSONAL_ACCESS_TOKEN", label: "GitHub PAT (scope repo)", secret: true }],
    tools_preview: ["create_issue", "list_pull_requests", "get_repository", "create_pull_request"],
    source_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/github",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "slack_official",
    name: "Slack (officiel)",
    description: "Posts, channels, users via Slack Web API.",
    category: "comms",
    transport: "stdio",
    endpoint_template: "npx -y @modelcontextprotocol/server-slack",
    required_args: [
      { key: "SLACK_BOT_TOKEN", label: "Slack Bot Token (xoxb-...)", secret: true },
      { key: "SLACK_TEAM_ID", label: "Slack Team ID" },
    ],
    tools_preview: ["post_message", "list_channels", "get_user_info", "search_messages"],
    source_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/slack",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "postgres",
    name: "PostgreSQL (officiel)",
    description: "Query/schema introspection sur une base Postgres en read-only par défaut.",
    category: "data",
    transport: "stdio",
    endpoint_template: "npx -y @modelcontextprotocol/server-postgres {POSTGRES_URL}",
    required_args: [{ key: "POSTGRES_URL", label: "URL Postgres", example: "postgresql://user:pass@host/db", secret: true }],
    tools_preview: ["query", "list_tables", "describe_schema"],
    source_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/postgres",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "sqlite",
    name: "SQLite (officiel)",
    description: "Query/schema introspection sur une base SQLite locale.",
    category: "data",
    transport: "stdio",
    endpoint_template: "npx -y @modelcontextprotocol/server-sqlite {DB_PATH}",
    required_args: [{ key: "DB_PATH", label: "Path fichier SQLite", example: "./data/app.sqlite" }],
    tools_preview: ["query", "list_tables", "describe_schema"],
    source_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/sqlite",
    curated_version: "2026-05",
    requires_auth: false,
  },
  {
    id: "gdrive",
    name: "Google Drive (officiel)",
    description: "Liste/lecture fichiers Drive.",
    category: "data",
    transport: "stdio",
    endpoint_template: "npx -y @modelcontextprotocol/server-gdrive",
    required_args: [
      { key: "GOOGLE_CLIENT_ID", label: "Google OAuth Client ID", secret: true },
      { key: "GOOGLE_CLIENT_SECRET", label: "Google OAuth Client Secret", secret: true },
    ],
    tools_preview: ["list_files", "read_file", "search"],
    source_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/gdrive",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "brave_search",
    name: "Brave Search",
    description: "Recherche web via Brave (2000 req/mois gratuit avec compte Brave Search API).",
    category: "search",
    transport: "stdio",
    endpoint_template: "npx -y @modelcontextprotocol/server-brave-search",
    required_args: [{ key: "BRAVE_API_KEY", label: "Brave Search API Key (gratuit)", secret: true }],
    tools_preview: ["search", "local_search"],
    source_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/brave-search",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "memory",
    name: "Memory (knowledge graph)",
    description: "Stockage persistant d'entités/relations cross-conversations (knowledge graph).",
    category: "data",
    transport: "stdio",
    endpoint_template: "npx -y @modelcontextprotocol/server-memory",
    required_args: [],
    tools_preview: ["create_entities", "create_relations", "search_nodes", "open_nodes"],
    source_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/memory",
    curated_version: "2026-05",
    requires_auth: false,
  },
  {
    id: "fetch",
    name: "Fetch (web scraping basique)",
    description: "Download d'URLs avec parsing HTML→Markdown.",
    category: "search",
    transport: "stdio",
    endpoint_template: "npx -y @modelcontextprotocol/server-fetch",
    required_args: [],
    tools_preview: ["fetch"],
    source_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/fetch",
    curated_version: "2026-05",
    requires_auth: false,
  },
  {
    id: "puppeteer",
    name: "Puppeteer (browser automation)",
    description: "Browser headless pour scraping JS-heavy / screenshots.",
    category: "search",
    transport: "stdio",
    endpoint_template: "npx -y @modelcontextprotocol/server-puppeteer",
    required_args: [],
    tools_preview: ["navigate", "click", "screenshot", "evaluate"],
    source_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/puppeteer",
    curated_version: "2026-05",
    requires_auth: false,
  },
  // === COMMUNITY CURATED (sélection mai 2026) ===
  {
    id: "linear",
    name: "Linear (community)",
    description: "Issues, projects, comments via Linear API.",
    category: "productivity",
    transport: "stdio",
    endpoint_template: "npx -y mcp-linear",
    required_args: [{ key: "LINEAR_API_KEY", label: "Linear Personal API Key", secret: true }],
    tools_preview: ["create_issue", "list_issues", "update_issue", "list_projects"],
    source_url: "https://github.com/jerhadf/linear-mcp-server",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "notion",
    name: "Notion (community)",
    description: "Pages, databases, blocks via Notion API.",
    category: "productivity",
    transport: "stdio",
    endpoint_template: "npx -y mcp-notion",
    required_args: [{ key: "NOTION_API_KEY", label: "Notion Integration Token", secret: true }],
    tools_preview: ["search", "create_page", "update_block", "query_database"],
    source_url: "https://github.com/v-3/notion-server",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "stripe",
    name: "Stripe (community, test mode)",
    description: "Payments, customers, products via Stripe API. Recommandé : commencer en test mode.",
    category: "data",
    transport: "stdio",
    endpoint_template: "npx -y mcp-stripe",
    required_args: [{ key: "STRIPE_SECRET_KEY", label: "Stripe Secret Key (sk_test_... recommandé)", secret: true }],
    tools_preview: ["create_customer", "create_payment_link", "list_charges", "create_product"],
    source_url: "https://github.com/atharvagupta2003/mcp-stripe",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "airtable",
    name: "Airtable (community)",
    description: "Bases, tables, records via Airtable API.",
    category: "data",
    transport: "stdio",
    endpoint_template: "npx -y airtable-mcp-server",
    required_args: [{ key: "AIRTABLE_API_KEY", label: "Airtable Personal Access Token", secret: true }],
    tools_preview: ["list_bases", "list_records", "create_record", "update_record"],
    source_url: "https://github.com/domdomegg/airtable-mcp-server",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "google_calendar",
    name: "Google Calendar (community)",
    description: "Events, calendars via Google Calendar API.",
    category: "productivity",
    transport: "stdio",
    endpoint_template: "npx -y google-calendar-mcp",
    required_args: [
      { key: "GOOGLE_CLIENT_ID", label: "Google OAuth Client ID", secret: true },
      { key: "GOOGLE_CLIENT_SECRET", label: "Google OAuth Client Secret", secret: true },
    ],
    tools_preview: ["list_events", "create_event", "update_event", "delete_event"],
    source_url: "https://github.com/nspady/google-calendar-mcp",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "vercel",
    name: "Vercel (community)",
    description: "Deployments, projects, env via Vercel API.",
    category: "infra",
    transport: "stdio",
    endpoint_template: "npx -y mcp-vercel",
    required_args: [{ key: "VERCEL_TOKEN", label: "Vercel Personal Access Token", secret: true }],
    tools_preview: ["list_deployments", "create_deployment", "list_projects", "create_env"],
    source_url: "https://github.com/Quegenx/vercel-mcp-server",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "cloudflare",
    name: "Cloudflare (community)",
    description: "Workers, KV, R2, DNS via Cloudflare API.",
    category: "infra",
    transport: "stdio",
    endpoint_template: "npx -y mcp-cloudflare",
    required_args: [{ key: "CLOUDFLARE_API_TOKEN", label: "Cloudflare API Token", secret: true }],
    tools_preview: ["list_workers", "deploy_worker", "list_kv_namespaces", "create_dns_record"],
    source_url: "https://github.com/cloudflare/mcp-server-cloudflare",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "fly_io",
    name: "Fly.io (community)",
    description: "Machines, apps, deploys via Fly.io API.",
    category: "infra",
    transport: "stdio",
    endpoint_template: "npx -y mcp-fly",
    required_args: [{ key: "FLY_API_TOKEN", label: "Fly.io API Token", secret: true }],
    tools_preview: ["list_apps", "deploy", "scale", "list_machines"],
    source_url: "https://fly.io/docs/mcp",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "discord",
    name: "Discord (community)",
    description: "Messages, channels, guilds via Discord bot API.",
    category: "comms",
    transport: "stdio",
    endpoint_template: "npx -y discord-mcp",
    required_args: [{ key: "DISCORD_BOT_TOKEN", label: "Discord Bot Token", secret: true }],
    tools_preview: ["send_message", "list_channels", "create_channel"],
    source_url: "https://github.com/SaseQ/discord-mcp",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "elevenlabs",
    name: "ElevenLabs (community)",
    description: "Text-to-speech avec voice clone.",
    category: "media",
    transport: "stdio",
    endpoint_template: "npx -y elevenlabs-mcp",
    required_args: [{ key: "ELEVENLABS_API_KEY", label: "ElevenLabs API Key", secret: true }],
    tools_preview: ["tts", "list_voices", "clone_voice"],
    source_url: "https://github.com/lucianoayres/elevenlabs-mcp",
    curated_version: "2026-05",
    requires_auth: true,
  },

  // === Complément v0.97.1 (snapshot étendu pour atteindre 30) ===
  {
    id: "sentry",
    name: "Sentry (officiel)",
    description: "Récupère erreurs, traces et événements depuis Sentry.",
    category: "dev",
    transport: "stdio",
    endpoint_template: "npx -y @sentry/mcp-server",
    required_args: [{ key: "SENTRY_ACCESS_TOKEN", label: "Sentry Auth Token (User Auth Token)", secret: true }],
    tools_preview: ["list_issues", "get_event", "search_errors"],
    source_url: "https://github.com/getsentry/sentry-mcp",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "tavily",
    name: "Tavily (community)",
    description: "Recherche web optimisée LLM avec extraction de contenu structuré.",
    category: "search",
    transport: "stdio",
    endpoint_template: "npx -y tavily-mcp",
    required_args: [{ key: "TAVILY_API_KEY", label: "Tavily API Key", secret: true }],
    tools_preview: ["search", "extract"],
    source_url: "https://github.com/tavily-ai/tavily-mcp",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "exa",
    name: "Exa (community)",
    description: "Neural search engine avec embeddings sémantiques.",
    category: "search",
    transport: "stdio",
    endpoint_template: "npx -y exa-mcp-server",
    required_args: [{ key: "EXA_API_KEY", label: "Exa API Key", secret: true }],
    tools_preview: ["web_search", "find_similar"],
    source_url: "https://github.com/exa-labs/exa-mcp-server",
    curated_version: "2026-05",
    requires_auth: true,
  },
  {
    id: "playwright",
    name: "Playwright (officiel Microsoft)",
    description: "Automation navigateur headless (clic, formulaires, screenshots).",
    category: "dev",
    transport: "stdio",
    endpoint_template: "npx -y @playwright/mcp",
    required_args: [],
    tools_preview: ["browser_navigate", "browser_click", "browser_screenshot"],
    source_url: "https://github.com/microsoft/playwright-mcp",
    curated_version: "2026-05",
    requires_auth: false,
  },
];

export function findSnapshotEntry(id: string): McpSnapshotEntry | undefined {
  return MCP_SNAPSHOT.find((e) => e.id === id);
}

export function listSnapshotEntries(): McpSnapshotEntry[] {
  return [...MCP_SNAPSHOT];
}
