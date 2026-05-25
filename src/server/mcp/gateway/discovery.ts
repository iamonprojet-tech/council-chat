// PR-OMEGA PR-1 v0.86.0 — MCP discovery (catalogue + recherche keyword).
//
// Brief : "IA détecte manque outil → suggère MCP → user valide → install auto".
// MVP : catalogue statique en mémoire (community known + officiels mai 2026).
// Web discovery réelle (Tavily / npm registry / pypi) en PR ultérieure.

import type { ToolCategory } from "./tools_registry.ts";

export interface McpCandidate {
  id: string;
  name: string;
  description: string;
  category: ToolCategory;
  source_url: string;
  package_name: string | null;
  package_manager: "npm" | "pip" | "docker" | "remote" | null;
  github_stars: number | null;
  license: string;
  last_commit_iso: string | null;
  capabilities: string[];
  risk_level: "low" | "medium" | "high";
  official: boolean;
  tags: string[];
}

const CATALOG: McpCandidate[] = [
  {
    id: "shopify-storefront",
    name: "Shopify Storefront MCP",
    description:
      "Read-only access to Shopify storefront API (products, collections, customers).",
    category: "business",
    source_url: "https://github.com/Shopify/storefront-mcp",
    package_name: "@shopify/storefront-mcp",
    package_manager: "npm",
    github_stars: 1200,
    license: "MIT",
    last_commit_iso: "2026-05-01T00:00:00Z",
    capabilities: ["external_read"],
    risk_level: "low",
    official: true,
    tags: ["shopify", "ecommerce", "products", "storefront", "read"],
  },
  {
    id: "shopify-admin",
    name: "Shopify Admin MCP",
    description:
      "Admin GraphQL access to Shopify (create/update products, manage orders, inventory).",
    category: "business",
    source_url: "https://github.com/Shopify/admin-mcp",
    package_name: "@shopify/admin-mcp",
    package_manager: "npm",
    github_stars: 1500,
    license: "MIT",
    last_commit_iso: "2026-05-10T00:00:00Z",
    capabilities: ["external_write", "monetary", "credential_required"],
    risk_level: "high",
    official: true,
    tags: ["shopify", "ecommerce", "admin", "orders", "products", "inventory"],
  },
  {
    id: "stripe-remote",
    name: "Stripe Remote MCP",
    description:
      "Stripe payments, customers, charges, refunds via remote MCP (mcp.stripe.com).",
    category: "business",
    source_url: "https://mcp.stripe.com",
    package_name: null,
    package_manager: "remote",
    github_stars: null,
    license: "Proprietary",
    last_commit_iso: null,
    capabilities: ["monetary", "external_write", "credential_required"],
    risk_level: "high",
    official: true,
    tags: ["stripe", "payments", "billing", "subscriptions", "monetary"],
  },
  {
    id: "paypal-mcp",
    name: "PayPal MCP",
    description: "PayPal payments and order management.",
    category: "business",
    source_url: "https://github.com/paypal/paypal-mcp",
    package_name: "@paypal/mcp-server",
    package_manager: "npm",
    github_stars: 400,
    license: "Apache-2.0",
    last_commit_iso: "2026-04-15T00:00:00Z",
    capabilities: ["monetary", "external_write", "credential_required"],
    risk_level: "high",
    official: true,
    tags: ["paypal", "payments", "monetary"],
  },
  {
    id: "slack-official",
    name: "Slack MCP",
    description: "Send messages, manage channels, read threads.",
    category: "comms",
    source_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/slack",
    package_name: "@modelcontextprotocol/server-slack",
    package_manager: "npm",
    github_stars: 8000,
    license: "MIT",
    last_commit_iso: "2026-05-12T00:00:00Z",
    capabilities: ["external_write", "credential_required"],
    risk_level: "medium",
    official: true,
    tags: ["slack", "messaging", "comms", "notifications"],
  },
  {
    id: "telegram-bot",
    name: "Telegram Bot MCP",
    description: "Telegram bot API (send messages, manage chats, files).",
    category: "comms",
    source_url: "https://github.com/community/telegram-mcp",
    package_name: "telegram-mcp-server",
    package_manager: "npm",
    github_stars: 250,
    license: "MIT",
    last_commit_iso: "2026-05-08T00:00:00Z",
    capabilities: ["external_write", "credential_required"],
    risk_level: "medium",
    official: false,
    tags: ["telegram", "bot", "messaging", "comms"],
  },
  {
    id: "gmail-google",
    name: "Gmail (Google MCP)",
    description: "Read / send / search / label Gmail messages.",
    category: "comms",
    source_url: "https://github.com/googleworkspace/gmail-mcp",
    package_name: "@google/gmail-mcp",
    package_manager: "npm",
    github_stars: 3500,
    license: "Apache-2.0",
    last_commit_iso: "2026-05-15T00:00:00Z",
    capabilities: ["external_write", "credential_required"],
    risk_level: "medium",
    official: true,
    tags: ["gmail", "email", "google", "comms"],
  },
  {
    id: "supabase-mcp",
    name: "Supabase MCP",
    description: "Supabase Postgres + Storage + Auth, RLS-aware.",
    category: "data",
    source_url: "https://github.com/supabase/mcp",
    package_name: "@supabase/mcp",
    package_manager: "npm",
    github_stars: 2400,
    license: "Apache-2.0",
    last_commit_iso: "2026-05-09T00:00:00Z",
    capabilities: ["external_write", "external_read", "credential_required"],
    risk_level: "medium",
    official: true,
    tags: ["supabase", "postgres", "database", "auth", "rls"],
  },
  {
    id: "postgres-mcp",
    name: "Postgres MCP",
    description: "Direct Postgres read/write via standard libpq.",
    category: "data",
    source_url:
      "https://github.com/modelcontextprotocol/servers/tree/main/src/postgres",
    package_name: "@modelcontextprotocol/server-postgres",
    package_manager: "npm",
    github_stars: 9000,
    license: "MIT",
    last_commit_iso: "2026-05-14T00:00:00Z",
    capabilities: ["external_write", "external_read", "credential_required"],
    risk_level: "medium",
    official: true,
    tags: ["postgres", "database", "sql"],
  },
  {
    id: "prisma-mcp",
    name: "Prisma MCP",
    description: "Prisma ORM MCP (schema introspection + queries).",
    category: "data",
    source_url: "https://github.com/prisma/prisma-mcp",
    package_name: "prisma",
    package_manager: "npm",
    github_stars: 5000,
    license: "Apache-2.0",
    last_commit_iso: "2026-05-11T00:00:00Z",
    capabilities: ["external_write", "external_read"],
    risk_level: "medium",
    official: true,
    tags: ["prisma", "orm", "database"],
  },
  {
    id: "aws-mcp",
    name: "AWS Labs MCP",
    description: "AWS S3 / EC2 / Lambda / DynamoDB via official MCP.",
    category: "infra",
    source_url: "https://github.com/awslabs/mcp",
    package_name: "@awslabs/mcp",
    package_manager: "npm",
    github_stars: 9000,
    license: "Apache-2.0",
    last_commit_iso: "2026-05-13T00:00:00Z",
    capabilities: ["external_write", "external_read", "credential_required", "monetary"],
    risk_level: "high",
    official: true,
    tags: ["aws", "cloud", "s3", "ec2", "lambda", "infra"],
  },
  {
    id: "git-official",
    name: "Git MCP",
    description: "Local git operations (clone, commit, diff, log).",
    category: "dev",
    source_url:
      "https://github.com/modelcontextprotocol/servers/tree/main/src/git",
    package_name: "@modelcontextprotocol/server-git",
    package_manager: "npm",
    github_stars: 9000,
    license: "MIT",
    last_commit_iso: "2026-05-14T00:00:00Z",
    capabilities: ["external_write", "external_read"],
    risk_level: "medium",
    official: true,
    tags: ["git", "vcs", "dev"],
  },
  {
    id: "memory-official",
    name: "Memory MCP",
    description: "Persistent memory store (knowledge graph).",
    category: "data",
    source_url:
      "https://github.com/modelcontextprotocol/servers/tree/main/src/memory",
    package_name: "@modelcontextprotocol/server-memory",
    package_manager: "npm",
    github_stars: 9000,
    license: "MIT",
    last_commit_iso: "2026-05-14T00:00:00Z",
    capabilities: ["external_write", "external_read"],
    risk_level: "low",
    official: true,
    tags: ["memory", "knowledge-graph", "rag"],
  },
  {
    id: "notion-mcp",
    name: "Notion MCP",
    description: "Notion pages, databases, search.",
    category: "business",
    source_url: "https://github.com/makenotion/notion-mcp-server",
    package_name: "@notionhq/notion-mcp-server",
    package_manager: "npm",
    github_stars: 6500,
    license: "MIT",
    last_commit_iso: "2026-05-15T00:00:00Z",
    capabilities: ["external_write", "external_read", "credential_required"],
    risk_level: "medium",
    official: true,
    tags: ["notion", "docs", "wiki", "productivity"],
  },
  {
    id: "linear-mcp",
    name: "Linear MCP",
    description: "Linear issues, projects, cycles.",
    category: "business",
    source_url: "https://github.com/linear/linear-mcp",
    package_name: "@linear/mcp-server",
    package_manager: "npm",
    github_stars: 2200,
    license: "MIT",
    last_commit_iso: "2026-05-14T00:00:00Z",
    capabilities: ["external_write", "external_read", "credential_required"],
    risk_level: "medium",
    official: true,
    tags: ["linear", "issues", "project-management"],
  },
  {
    id: "airtable-mcp",
    name: "Airtable MCP",
    description: "Airtable bases, tables, records.",
    category: "business",
    source_url: "https://github.com/community/airtable-mcp",
    package_name: "airtable-mcp-server",
    package_manager: "npm",
    github_stars: 180,
    license: "MIT",
    last_commit_iso: "2026-05-02T00:00:00Z",
    capabilities: ["external_write", "external_read", "credential_required"],
    risk_level: "medium",
    official: false,
    tags: ["airtable", "database", "nocode"],
  },
  {
    id: "pennylane-wrapper",
    name: "Pennylane (wrapper to-build)",
    description:
      "Wrapper custom autour de l'API Pennylane (compta FR : factures, clients, transactions).",
    category: "business",
    source_url: "https://pennylane.com/api",
    package_name: null,
    package_manager: null,
    github_stars: null,
    license: "Custom",
    last_commit_iso: null,
    capabilities: ["external_write", "external_read", "credential_required", "monetary"],
    risk_level: "high",
    official: false,
    tags: ["pennylane", "compta", "france", "facture", "accounting"],
  },
  {
    id: "indy-wrapper",
    name: "Indy (wrapper to-build)",
    description:
      "Wrapper custom autour de l'API Indy (compta freelance FR : URSSAF, TVA).",
    category: "business",
    source_url: "https://indy.fr/api",
    package_name: null,
    package_manager: null,
    github_stars: null,
    license: "Custom",
    last_commit_iso: null,
    capabilities: ["external_write", "external_read", "credential_required", "monetary"],
    risk_level: "high",
    official: false,
    tags: ["indy", "compta", "freelance", "urssaf", "tva"],
  },
];

export function listCatalog(): McpCandidate[] {
  return CATALOG.slice();
}

export function searchCatalog(query: string): McpCandidate[] {
  const tokens = query.toLowerCase().split(/[\s,/.]+/).filter((t) => t.length > 1);
  if (tokens.length === 0) return [];
  return CATALOG.map((cand) => {
    const idl = cand.id.toLowerCase();
    const nl = cand.name.toLowerCase();
    const dl = cand.description.toLowerCase();
    const tl = cand.tags.map((t) => t.toLowerCase());
    let score = 0;
    for (const tok of tokens) {
      if (idl.includes(tok)) score += 3;
      if (nl.includes(tok)) score += 3;
      if (dl.includes(tok)) score += 1;
      if (tl.some((t) => t.includes(tok))) score += 2;
    }
    return { score, cand };
  })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((r) => r.cand);
}

export function getCandidate(id: string): McpCandidate | null {
  return CATALOG.find((c) => c.id === id) ?? null;
}
