# Runbook — Activation de l'ancrage WORM R2 (tamper-evidence externe)

> Dette n°1 (AGENTS.md) : l'ancrage externe immuable est la VRAIE tamper-evidence.
> Le HMAC keyed protège tant que la clé reste hors d'une DB volée ; l'ancrage WORM
> rend une **réécriture complète de la DB** détectable par un tiers immuable.
>
> État au 6-juin-2026 : **code livré, GATED OFF**. Rien ne tourne, zéro réseau, tant
> que les 5 étapes ci-dessous ne sont pas faites par Bibi. Aucune signature IA.

## ⚠️ Réalité R2 (vérifiée — ne PAS confondre avec AWS S3)

Cloudflare R2 **ne supporte PAS** l'Object Lock S3 par objet (`x-amz-object-lock-mode`,
`x-amz-object-lock-retain-until-date`, legal-hold). L'immutabilité vient d'une
**R2 Bucket Lock rule** (par bucket/prefix/durée). Le `PutObject` signé n'envoie donc
**aucun** header Object-Lock ; c'est la règle bucket qui rend l'objet immuable.

## Ce qui tourne une fois activé

`maybeStartWormAnchor()` (branché dans `index.ts`, post-`listen`) démarre un scheduler
horaire **seulement si** `isAnchoringActive()` (flag + tous les creds). Chaque tick :
lit la tête de chaîne (`getAuditChainTip`, O(1)) → dédup sur `audit.worm.last_hash` →
si nouvelle tête, `verifyAuditChain()` → construit un checkpoint (métadonnées only, 0 PII)
→ `PutObject` SigV4 vers R2 avec `If-None-Match: *` (412 = déjà ancré = OK) → persiste la
tête ancrée. Fail-safe strict : toute panne R2 est avalée, ne bloque jamais la prod.

## Étapes d'activation (Bibi)

1. **Créer le bucket R2** (dashboard Cloudflare ou `wrangler r2 bucket create boby-audit-worm`).
2. **Poser la Bucket Lock rule** sur le prefix `audit-checkpoints/`, rétention **30 jours**
   (dashboard R2 → Settings → Bucket lock, ou API/wrangler). C'est CETTE règle qui fait le WORM.
3. **Créer un token R2** (Access Key ID + Secret) avec permission *Object Read & Write* sur ce bucket.
4. **Déposer dans Doppler** (jamais en clair, jamais commit) :
   ```
   WORM_R2_ENABLED=true
   R2_BUCKET=boby-audit-worm
   R2_ACCOUNT_ID=<account id>
   R2_ACCESS_KEY_ID=<access key id>
   R2_SECRET_ACCESS_KEY=<secret>
   # optionnel : WORM_R2_OBJECT_LOCK_DAYS=30  WORM_R2_KEY_PREFIX=audit-checkpoints/
   # optionnel : R2_ENDPOINT=https://<account>.r2.cloudflarestorage.com (défaut auto)
   ```
5. `sudo systemctl restart boby.service` → le scheduler démarre (log `audit.worm.worm anchor scheduler started`).

## Vérification post-activation

- Log de boot : `audit.worm.worm anchor scheduler started (active)`.
- Après le 1er tick (≤ 1h) : un objet `audit-checkpoints/<rowid>-<hash16>.json` apparaît dans le bucket.
- Tester la dédup : un 2e tick sans nouvel event d'audit → pas de nouvel objet (status `skipped-unchanged`).
- Tester l'immutabilité : tenter d'écraser/supprimer l'objet via le token → refusé par la Bucket Lock rule.

## Rollback

- `WORM_R2_ENABLED=false` dans Doppler + `sudo systemctl restart boby.service` → scheduler ne démarre plus.
- Les objets déjà ancrés restent immuables jusqu'à expiration de la rétention (c'est voulu).

## Garde-fous code (ne pas régresser)

- Gated OFF = `maybeStartWormAnchor()` retourne `null`, n'arme aucun interval (aucun réseau/DB lourde).
- Erreurs R2 scrubées : statut + `cf-ray` uniquement, jamais le body ni l'`Authorization` (fuite access-key).
- Pas de dépendance npm (node:crypto + fetch global). Tests : `audit_worm_r2.test.ts`, `audit_worm_wire.test.ts`, `audit_worm_anchor.test.ts`.
