// Badge de statut d'un serveur MCP externe.
//
// Audit UI 2026-08-10, P2 #15 : le connecteur GitLab affichait « failed » (en
// anglais, en ambre) depuis toujours, alors qu'il n'a jamais été configuré —
// endpoint invalide, zéro outil découvert, jamais joint. « Échec » laisse
// croire à une panne passagère et invite à réessayer indéfiniment ; « Non
// configuré » dit quoi faire.

import type { McpServer } from "./types.ts";

export interface McpStatusBadge {
  label: string;
  className: string;
  title: string;
  /** Ligne d'explication sous l'endpoint, quand une action est attendue. */
  hint?: string;
}

/**
 * Un serveur qui n'a JAMAIS abouti (aucun outil découvert) n'est pas en panne :
 * il n'a jamais marché. On le distingue d'un serveur qui fonctionnait et vient
 * de tomber — les deux appellent des gestes différents.
 */
export function isNeverConfigured(server: Pick<McpServer, "install_status" | "tools_count">): boolean {
  return server.install_status === "failed" && server.tools_count === 0;
}

export function mcpStatusBadge(
  server: Pick<McpServer, "install_status" | "tools_count"> & {
    adapter_error?: string | null;
    runtime_ready?: boolean;
  },
): McpStatusBadge {
  if (server.adapter_error) {
    return {
      label: "Échec",
      className: "bg-red/10 text-red border border-red/20",
      title: "L'adapter a échoué — le stockage d'une clé ne suffit pas",
      hint: server.adapter_error,
    };
  }
  if (isNeverConfigured(server)) {
    return {
      label: "Non configuré",
      className: "bg-muted/10 text-muted border border-border",
      title: "Aucun outil n'a jamais été découvert sur ce serveur",
      hint: "Jamais joint : vérifiez l'adresse et la clé, ou supprimez ce service.",
    };
  }
  if (server.install_status === "ready" && server.runtime_ready !== true) {
    return {
      label: "En attente",
      className: "bg-amber/10 text-amber border border-amber/20",
      title: "Aucune sonde runtime fraîche ne prouve que ce serveur est prêt",
      hint: "Sonde runtime requise : ce n'est pas READY.",
    };
  }
  if (server.install_status === "ready" && server.tools_count === 0) {
    return {
      label: "En attente",
      className: "bg-amber/10 text-amber border border-amber/20",
      title: "0 outil — PENDING / NOT_SUPPORTED, pas READY",
      hint: "Aucun outil découvert : ce n'est pas READY.",
    };
  }
  switch (server.install_status) {
    case "ready":
      return {
        label: "Prêt",
        className: "bg-green/10 text-green border border-green/20",
        title: `${server.tools_count} outil(s) disponible(s)`,
      };
    case "failed":
      return {
        label: "Échec",
        className: "bg-red/10 text-red border border-red/20",
        title: "Le serveur répondait auparavant — dernier contact en échec",
        hint: "Serveur injoignable au dernier test.",
      };
    case "disabled":
      return {
        label: "Désactivé",
        className: "bg-muted/10 text-muted border border-border",
        title: "Serveur désactivé — ses outils ne sont pas appelables",
      };
    case "pending":
    default:
      return {
        label: "En attente",
        className: "bg-amber/10 text-amber border border-amber/20",
        title: "Découverte des outils pas encore effectuée",
      };
  }
}
