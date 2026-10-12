# 005 — Fork de conversation : « Repartir d'ici »

- **Statut** : proposed
- **Auteur** : Claude (mandat Bibi, session du 13 octobre 2026)
- **Date** : 2026-10-13
- **Lien PR** : <à remplir au merge>
- **Supersedes** : —
- **Veille** : `docs/briefs/VEILLE-FEATURES-2026-10-13.md` §3 ligne 5 (LibreChat : fork à
  trois options sur l'arbre de messages ; boby a un fil linéaire).

---

## Goal

Depuis n'importe quel message d'un fil, Bibi ouvre une nouvelle conversation qui
reprend exactement l'historique jusqu'à ce message, pour explorer une variante
sans polluer le fil d'origine.

## Non-goals

- Pas d'arbre de messages ni de `parent_id` : les messages restent linéaires, le
  fork est une **copie** dans une nouvelle conversation.
- Pas de fork partiel par branches (LibreChat `INCLUDE_BRANCHES`) : une seule
  option, « jusqu'à ce message inclus ».
- Pas de fusion retour vers l'origine.
- Pas de copie des runs, ordres de travail, workflows ou coûts rattachés : seuls
  les messages et le contexte (`context_path`, projet, mode) sont repris.

## Constraints

- **Données** : les messages copiés reçoivent de nouveaux identifiants ; l'origine
  n'est jamais modifiée. Les messages `streaming`/`pending` sont copiés avec le
  statut `done` (une variante repart d'un état stable) ; un message `error` reste
  `error` (l'orchestrateur et les ordres de travail ne retiennent que les `done`,
  une erreur ne doit pas devenir du contexte). La métadonnée `workflow_id` n'est
  pas recopiée : elle activerait dans la variante des boutons d'approbation agissant
  sur le workflow de la conversation source.
- **Sécurité** : route sous l'auth session globale ; `messageId` doit appartenir à
  la conversation visée, sinon 400 ; aucune interpolation SQL.
- **Chirurgie** : une route dans `app.ts` à côté de `summarize-restart` (même
  style, mêmes helpers `db.ts`), un bouton par bulle dans `ChatThread.tsx`, le
  câblage minimal `ClaudeShell` → `App`.
- **Performance** : la copie est une boucle d'`insertMessage` ; un fil de 500
  messages reste sous la seconde en SQLite local. Pas de transaction explicite :
  un échec à mi-chemin laisse une conversation partielle visible, acceptable et
  audité.

## Inputs

| Source | Forme | Validation | Notes |
|---|---|---|---|
| `POST /api/conversations/:id/fork` | JSON `{ messageId }` | 404 si conversation inconnue ; 400 si `messageId` absent ou hors de la conversation | |
| Clic « Repartir d'ici » sur une bulle | `messageId` | bouton présent sur les messages `done` uniquement | |

## Outputs

| Destination | Forme | Garanties | Notes |
|---|---|---|---|
| `200` | `{ ok, conversation, copied, from: { conversationId, messageId } }` | titre `<titre> — variante`, même mode, même projet, même `context_path` | |
| Base | nouvelle conversation + `copied` messages dans l'ordre d'origine | nouveaux ids, origine intacte | |
| Audit | `conversation.fork { from, to, message_id, copied }` | hash-chain existante | |
| UI | bascule sur la nouvelle conversation, focus composer, toast | | |

## Acceptance

- [ ] `conversation_fork_inject.test.ts` : 404 inconnue ; 400 sans `messageId` ; 400
      message d'une autre conversation ; 200 copie exactement les messages jusqu'à
      la cible incluse, dans l'ordre, avec de nouveaux ids et le statut `done` ;
      mode, projet et `context_path` repris ; l'origine garde tous ses messages ;
      fork sur le premier message → 1 message copié.
- [ ] `npm run check` vert ; `npm run build` vert ; couverture des lignes du diff
      serveur ≥ 80 %.
- [ ] Le bouton n'apparaît pas sur les messages en cours de streaming.

## Risques / questions ouvertes

- Titre : `— variante` peut s'empiler (`— variante — variante`) sur un fork de
  fork ; acceptable, Bibi renomme depuis la barre latérale.
- Les coûts de session repartent à zéro dans la variante : attendu.
