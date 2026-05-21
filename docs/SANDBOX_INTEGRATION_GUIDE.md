# Guide d'intégration Pre-exec Sandbox dans executor.ts

**Pour Antigravity (Phase A6 du mandat v2)**
**Source** : audit Codex préparatoire 2026-05-21 02h

## Point d'insertion

✅ **DANS `execute()`** juste avant `spawn()` — mais APRÈS toute la
validation faite dans `startExecution()` (existence, allowlist `realpath`,
anti-double-exécution, consommation one-shot du WO).

❌ **NE PAS** mettre `runSandboxed()` avant l'allowlist : la sandbox doit
être dérivée d'un `wo.project_path` déjà validé.

## Pattern de remplacement

```typescript
async function execute(run: ExecutorRun, wo: WorkOrder, emit: Emit) {
  // ... emit "running", logLines, etc. (inchangé)

  // ===== NOUVEAU : sandbox =====
  let executionPath = wo.project_path; // chemin par défaut
  let sandboxResult: SandboxResult | null = null;

  try {
    const sandbox = await runSandboxed(
      {
        workOrderId: row.id,
        projectPath: wo.project_path,
        // testCommand pourrait venir d'un setting projet
      },
      async (worktreePath) => {
        executionPath = worktreePath; // child travaillera ici
        // L'exécution réelle se fait dans le bloc spawn ci-dessous,
        // PAS dans ce callback. On stocke juste le path.
      },
    );
    sandboxResult = sandbox;
  } catch (err) {
    // Si sandbox échoue à se créer, fallback : exécution directe
    // sur wo.project_path (mode legacy).
    emitLog("sys", `Sandbox indisponible, fallback direct: ${err}`);
  }
  // =============================

  // Reste du code : on remplace { cwd: wo.project_path } par
  // { cwd: executionPath } et { cwd: ... } dans tous les spawn / runCli.

  const args = isClaude
    ? [...] // claude flags
    : isGemini
      ? [...] // gemini flags
      : ["exec", "--sandbox", "workspace-write", "--skip-git-repo-check",
         "-C", executionPath, // ← worktreePath quand sandbox active
         "--color", "never", prompt];

  child = spawn(wrappedCmd, wrappedArgs, {
    cwd: executionPath, // ← worktreePath quand sandbox active
    env: execEnv,
    detached: true,
  });

  // ... reste inchangé

  // Quand le child finit avec succès :
  if (code === 0 && sandboxResult) {
    // Auto-commit fait par runSandboxed déjà
    // Récupère le diff capturé
    emitLog("sys", `Sandbox preview : ${sandboxResult.diffStats.filesChanged} fichiers, ` +
                   `+${sandboxResult.diffStats.additions}/-${sandboxResult.diffStats.deletions}`);

    // ⚠️ POINT CRITIQUE : appliquer la sandbox vers wo.project_path
    // AVANT verifyRun, sinon verifyRun lit l'ancien projet et FAIL.
    const apply = applyDecision(sandboxResult, wo.project_path, "approve-and-merge");
    if (!apply.ok) {
      emitLog("sys", `Sandbox merge échec : ${apply.message}`);
      // Le projet réel reste intact, c'est OK.
    }
  }
}
```

## Risques d'intégration (Codex analysis)

| Composant | Risque | OK ? |
|---|---|---|
| `heartbeat run_attempts` | Indépendant du cwd | ✅ OK |
| `emit logs WebSocket` | Logs viennent de stdout/stderr, pas du FS | ✅ OK (mais ajuster le message "dans ${wo.project_path}") |
| **`verifyRun` cross-verification** | Lit `wo.project_path`. Si pas mergé → FAIL | 🔴 **CRITIQUE** |
| `caffeinate wrapper` | Wrap le process, pas le dossier | ✅ OK |

## ⚠️ verifyRun — le point critique

`verifyRun()` actuel relit les fichiers via `wo.project_path`. Si les
modifs restent dans le worktree sandbox sans être mergées :
- verifyRun lit l'**ancien** projet
- Tous les critères d'acceptation FAIL
- Faux négatif systématique

**3 stratégies possibles** :

### Stratégie 1 (recommandée par Codex) — Apply puis verify
```
sandbox.execute → autoCommit → applyDecision(approve-and-merge)
  → verifyRun(wo.project_path) → résultat final
```
✅ Compatible avec le contrat actuel "fichiers RÉELS"
✅ Pas de modif majeure de verifyRun
❌ Le merge est "automatique" — pas de review Bibi entre les deux

### Stratégie 2 — Verify dans la sandbox
```
sandbox.execute → autoCommit → verifyRun(worktreePath)
  → si PASS, applyDecision(approve-and-merge)
  → si FAIL, applyDecision(reject-and-cleanup)
```
✅ Review du verdict avant merge
❌ Modifier verifyRun pour accepter un path custom

### Stratégie 3 — Mode "preview" pur (le diamant complet)
```
sandbox.execute → autoCommit → verifyRun(worktreePath)
  → emit "preview-ready" via WebSocket avec diff + verdict
  → Bibi décide approve/reject dans l'UI
  → applyDecision selon le choix
```
✅ Le vrai "diamant Gemini" : humain approuve un FAIT
❌ Nécessite endpoints HTTP supplémentaires + UI dédiée
❌ Modifier la machine d'état du run (nouveau status "awaiting-preview")

## Recommandation pour Antigravity

**Phase A6 (cette nuit)** : Stratégie 1 (la plus simple, compatible).
Antigravity insert la sandbox dans `execute()`, applique automatiquement
avant verifyRun. Comportement existant préservé, valeur ajoutée :
modifs unstaged capturées + audit complet du diff.

**Phase B future** : Migrer vers Stratégie 3 quand l'UI prévue par
Antigravity pour les previews sera prête.

## Champs DB et audit

- `run.project_path` : continue de pointer sur le projet RÉEL (jamais worktree)
- `wo.project_path` : idem
- Audit events : ajouter `sandbox_branch` et `worktree_path` aux events
  `executor.run.start` et `.finish` pour traçabilité

## Cleanup

- Si le child crash → la sandbox doit être cleanup (worktree supprimé)
- Si Strategy 1 échoue à merger → laisser le worktree pour investigation
  (audit event `executor.run.sandbox_apply_failed`)
- Si Bibi tue le run via `cancelExecution` → cleanup worktree dans `killTree`

---

*Source : audit Codex executor.ts analyse pré-branchement, nuit
2026-05-20→21. Sauvegardé pour qu'Antigravity ait toutes les cartes.*
