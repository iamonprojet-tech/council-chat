# Audit croisé Codex — résultats et corrections

Audit réalisé par **Codex** (`codex exec`, lecture seule) sur le MVP, puis
corrections appliquées par Claude Code. Conforme au workflow de délégation.

## Bloquants — tous corrigés

| # | Relevé par Codex | Correction appliquée |
|---|---|---|
| B1 | WebSocket sans contrôle d'origine : une page web tierce pouvait atteindre `127.0.0.1` et lire les événements (logs executor inclus). | Allowlist d'`Origin` sur REST (hook `onRequest`) **et** sur la WebSocket ; `bodyLimit` ajouté. |
| B2 | Allowlist de l'executor contournable par symlink (`resolve()` lexical). | Résolution **realpath** (`realpathSync.native`) des racines et de la cible. |
| B3 | Executor sans timeout, sans annulation, processus zombie possible. | Timeout dur (20 min), `kill` de l'arbre de processus, registre des runs actifs, endpoint + bouton **Annuler**. |

## Majeurs — corrigés

| # | Relevé | Correction |
|---|---|---|
| M1 | L'override d'exécutant modifiait un work order déjà approuvé. | Override supprimé ; l'exécutant est celui du work order approuvé (un seul bouton). |
| M2 | Aucun verrou anti-double-exécution. | Registre des runs : refus si le work order ou le dossier est déjà en cours. |
| M3 | Schéma work order trop permissif. | `minItems` sur `tasks`/`acceptance_criteria`, `minLength` sur les items, `pattern` rejetant les chemins absolus et `..`. |
| M4 | `normalize()` fabriquait du « valide » à partir d'invalide (défauts silencieux). | `normalize()` supprimé : la sortie brute est validée telle quelle ; le serveur ne fixe que `project_path`, `executor`, `requires_human_approval`. |
| M5 | Extraction JSON fragile (un `}` dans une chaîne cassait le parsing). | Parser conscient des chaînes et des échappements. |
| M6 | Les agents héritaient de tout `process.env` (secrets exposés). | `safeEnv()` : environnement filtré (PATH/HOME + variables d'auth des CLI) pour tous les spawns. |
| M7 | Commandes WebSocket non validées (`mode` invalide → débat ; participants non bornés). | `parseSendCommand` : `mode` validé, texte borné, participants dédupliqués et plafonnés. |
| M8 | Stream Ollama sans timeout de génération. | `AbortSignal.timeout(180 s)` combiné au signal d'annulation. |
| M9 | Le timeout CLI ne tuait pas les processus enfants. | Spawn `detached` + kill du groupe de processus. |
| M10 | Logs d'executor non persistés. | Chaque ligne de log d'executor est désormais écrite dans le JSONL. |
| M11 | Client REST ignorait les statuts HTTP et supposait du JSON. | Lecture tolérante côté client ; codes 400/404 corrects côté serveur. |

## Mineurs

| Relevé | Suite donnée |
|---|---|
| `selectAll` incluait des connecteurs désactivés | Corrigé : ne sélectionne que les connecteurs activés. |
| Proxy Vite vers `localhost` (risque IPv6) | Corrigé : `127.0.0.1` explicite. |
| Doc « 4 modes » vs UI | Corrigé : « 3 modes de conversation + 1 mode exécution ». |
| `supportsGroupDebate()` jamais utilisé | Conservé tel quel : tous les connecteurs le supportent (cosmétique). |
| Interface `Connector` peu contractuelle | Non traité — relève d'une V2, hors périmètre MVP. |

## Limites assumées (non corrigées dans ce MVP)

- Pas de **reprise/replay** des messages perdus pendant une coupure WebSocket
  (les messages restent en base ; pas d'endpoint de resynchronisation).
- Pas de **recovery au démarrage** des runs interrompus par un arrêt du serveur.
- Pas de **diff post-exécution** vérifiant que seuls les fichiers déclarés ont
  été touchés (l'agent rend déjà compte de son travail dans les logs).

Ces points sont documentés ici plutôt que masqués.
