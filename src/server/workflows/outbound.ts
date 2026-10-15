// Canal sortant d'un outil, d'après ses capacités déclarées au registre : ses
// arguments partent vers un service extérieur (audit 2026-06-15 F6). Règle
// partagée par l'auto-approbation (`auto_approve.ts`) et la fiche d'une
// demande (`day/fiche.ts`). Module pur.
//   - `credential_required` : gateway bootstrap (tavily/perplexity/brave,
//     gmail/github reads) — ces outils n'ont PAS `external_read` (cf.
//     bootstrap.ts), keyer dessus seul raterait les vrais outils d'exfil ;
//   - `external_read` : catalogue integrations (intégrations marketplace).
export function hasOutboundChannel(capabilities: readonly string[]): boolean {
  return capabilities.includes("external_read") || capabilities.includes("credential_required");
}
