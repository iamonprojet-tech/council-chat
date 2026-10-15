# 029 — Devise d'affichage

- **Statut** : proposed (décision n° 8 de Bibi, 15/10/2026). Code : branche `feat/v3-devise-20261015`, à fusionner après cette spec.
- **Goal** : lire chaque montant dans la devise choisie, au taux BCE daté, sans perdre le montant facturé par le fournisseur.
- **Non-goals** : autre source de taux ; migration (les montants restent `*_usd`) ; branchement des écrans (session 6) ; budgets et plafonds hors dollars.
- **Constraints** : flux `https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml` (taux pour 1 €) sans redirection, 5 s, 16 Ko, document complet, date réelle, taux > 0, USD présent ; cache 24 h, 10 min entre deux échecs, repli daté persistant (`fx.ecb.last`, `last_known`) ; aucun réseau sous `NODE_ENV=test` ; devise de facturation `null` si non vérifiable (Google, DeepSeek) ; codes ISO 4217 seulement.
- **Outputs** : `GET /api/fx/rates` → `{ ok, base, source, date, rates, read_at, last_known, billing }` ou `{ ok: false, error, billing }` ; `uiPrefs.currency` (ISO 4217 ou `null` = devise du fournisseur) par utilisateur via `GET /api/settings` et `POST /api/settings/ui-prefs` ; `src/web/lib/money.ts`.
- **Acceptance** : tests `node:test` (parseur, cache, repli, route, préférence, formateur) et E2E `tests/e2e/ui_v2_devise.e2e.test.mjs` verts.
- **Questions pour Bibi** : Google (compte Cloud Billing, EUR possible) et DeepSeek (CNY ou USD) facturent selon le compte alors que boby stocke des estimations en USD ; « par utilisateur » = en-tête `x-boby-user` (le navigateur ne l'envoie pas : `bibi`).
