# RCA — Tailscale daemon offline sur pod RunPod (25 mai 2026)

## Timeline
- ~22 mai 2026: dernière connexion Tailscale du pod runpod-monstre (visible dans Tailscale console)
- 22-25 mai: pod Tailscale daemon crashed silencieusement
- 25 mai 09:00 UTC: Bibi détecte au réveil que boby-local est en mock dans UI
- 25 mai 10:22 UTC: tunnel SSH systemd boby-vllm-tunnel.service mis en place, boby-local LIVE

## Root Cause
1. Tailscale daemon crashed sur pod (cause exacte inconnue, probablement OOM ou container restart)
2. Tailscale daemon non démarré au boot du container Docker (pas de systemd dans pod RunPod)
3. boby (côté VPS) n'avait AUCUN monitoring → silent failure pendant ~3 jours

## Tentatives infructueuses (documentées pour mémoire)
1. Tailscale userspace-networking → ne route pas TCP entrant vers services locaux
2. `tailscale serve --tcp` → mode TLS-terminated incompatible avec curl HTTP simple
3. socat bind 100.121.38.19 → fail "Cannot assign requested address" (pas d'interface réseau)
4. SSH proxy ssh.runpod.io → "unsupported channel type" pour port forwarding

## Solution adoptée
SSH tunnel direct via systemd:
- `ssh -L 127.0.0.1:8000:127.0.0.1:8000 root@213.173.111.111 -p 39889`
- Service systemd `boby-vllm-tunnel.service` avec Restart=always
- BOBY_LOCAL_VLLM_URL=http://127.0.0.1:8000 dans .env

## Limites
- IP RunPod (213.173.111.111) peut changer si pod stop/start
- Port SSH (39889) peut changer aussi
- Procédure manuelle pour update si changement

## Préventions implémentées / planifiées
- [x] Tunnel SSH systemd avec auto-restart
- [ ] PR-HEALTH-MONITOR (v0.89.3): détection automatique + Telegram alert + repair tentative
- [ ] Documentation runbook update IP/port pod (à créer dans docs/runbooks/)
- [ ] Considérer Tailscale en mode privilégié sur pod (besoin de --privileged Docker, RunPod-dependent)

## Coût impact
- 3 jours boby-local en mode dégradé (mock fallback)
- 0 perte de données
- 0 cost API externe perdu (boby-local = local, pas d'API ext)
- Temps debugging Bibi+Claude: ~90 min
