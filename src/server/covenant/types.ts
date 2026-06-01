// Covenant — "Coffre-Fort d'Ulysse" v0.
//
// Un covenant est un ensemble d'invariants DURS que l'utilisateur s'impose à
// lui-même ET aux agents qu'il lance. La propriété clé (prouvée par test) :
// l'enforcement vit au niveau OS/mount (volume Docker `:ro`), PAS au niveau
// applicatif — donc un agent root-dans-le-container ne peut PAS le contourner
// (échec noyau EROFS), contrairement à un hook applicatif type safetyVerdict
// qui ne garde que la MCP gateway et fuit sur les chemins shell/git.
//
// v0 couvre `kind: "path"` (path-lock). Les autres invariants (cap monétaire,
// révocation de connecteur, cérémonie multi-lignée) sont la roadmap, pas ce
// fichier — on prouve d'abord que l'amputation TIENT sur le seul mécanisme
// réellement non-bypassable.

/** Mode d'accès imposé sur un chemin verrouillé. */
export type LockMode =
  | "ro"; // read-only : monté en `:ro`, lecture OK, écriture refusée par le noyau.
// "none" (aucun accès) viendra plus tard (masquage tmpfs) — non implémenté v0.

/** Politique de levée d'un invariant. */
export type RevokePolicy =
  | "ceremony" // levable uniquement via cérémonie de révocation (multi-lignée, future)
  | "never"; //   jamais levable (verrou permanent)

/** Un invariant de type "chemin verrouillé". */
export interface PathLock {
  kind: "path";
  /** Chemin RELATIF à la racine du workspace (jamais absolu, jamais `..`). */
  path: string;
  mode: LockMode;
  revoke: RevokePolicy;
}

/** Pour l'instant un seul type d'invariant ; union ouverte pour la suite. */
export type Invariant = PathLock;

/** Un covenant complet, après parsing + validation. */
export interface Covenant {
  version: 1;
  /** Nom kebab-case, sert d'identifiant dans le ledger des refus. */
  covenant: string;
  locks: Invariant[];
}

/** Événement d'audit émis quand l'enforcement refuse une violation. */
export interface CovenantDenialEvent {
  kind: "covenant.deny";
  covenant: string;
  invariantKind: Invariant["kind"];
  /** Chemin (relatif) que l'action a tenté de violer. */
  target: string;
  /** Mécanisme qui a refusé — ici toujours "os.mount.ro" en v0. */
  enforcedBy: "os.mount.ro";
}
