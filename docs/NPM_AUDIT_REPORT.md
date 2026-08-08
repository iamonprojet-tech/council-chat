# npm audit — Boby Workspace

Généré automatiquement le 2026-08-08T13:09:54.633Z.

## Résumé

```json
{
  "info": 0,
  "low": 0,
  "moderate": 1,
  "high": 1,
  "critical": 0,
  "total": 2
}
```

## Détails

### hono

- Sévérité : **moderate**
- Dépendance directe : non
- Plage affectée : `<=4.12.33`
- Nœuds : `node_modules/hono`
- Effets : `aucun`
- Correctif npm : `true`
- Avis : Hono: ReDoS in CORS middleware via Access-Control-Request-Headers
  - source : https://github.com/advisories/GHSA-8j4g-w8fx-2239
  - sévérité : moderate
  - plage : `<4.12.34`
- Avis : Hono: `memo()` retains SSR output across requests, leading to cross-user data disclosure
  - source : https://github.com/advisories/GHSA-f23p-vx2j-j53r
  - sévérité : moderate
  - plage : `>=3.8.0 <4.12.34`
- Avis : Hono: Proxy Helper does not remove response headers listed in the `Connection` header
  - source : https://github.com/advisories/GHSA-79qm-7rj5-m7r9
  - sévérité : low
  - plage : `>=4.7.0 <4.12.34`
- Avis : Hono: Algorithmic Complexity DoS in Language Middleware
  - source : https://github.com/advisories/GHSA-54fx-42gc-7vw4
  - sévérité : moderate
  - plage : `>=4.12.0 <4.12.34`

### nanoid

- Sévérité : **high**
- Dépendance directe : non
- Plage affectée : `<3.3.17`
- Nœuds : `node_modules/nanoid`
- Effets : `aucun`
- Correctif npm : `true`
- Avis : nanoid: custom generators can loop indefinitely when size is zero
  - source : https://github.com/advisories/GHSA-2v37-7h3g-55p8
  - sévérité : high
  - plage : `<3.3.17`

