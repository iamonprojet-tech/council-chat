# BOBY V3 : THE SOVEREIGN AUTOPILOT
## ARCHITECTURE & PLAN D'EXÉCUTION BÉTON

**Auteur** : Architecte Senior IA / Systèmes Principal
**Statut** : DÉCISIONNEL STRICT (No Fluff, No Vendor Lock-in)
**Cible** : Mono-utilisateur (Bibi), Business-focused, Zéro API Pay-per-call.

---

## 1. DÉMOLITION DU RESTE DE FLUFF
Le brief est bon, mais je tranche d'emblée une ambiguïté des anciens documents (`INFRA_ARCHITECTURE_v1.md`) : il prévoyait un hôte Hetzner KVM dédié. Le nouveau brief stipule **"VPS OVH-4 (/dev/kvm OK confirmé)"**. Je valide : on consolide sur le VPS OVH-4. Plus de réseau externe intra-infrastucture, latence vsock optimale, réduction des coûts.

La "School" (Qwen 27B) reste sur RunPod, mais elle ne doit en AUCUN CAS ralentir la prod business. RunPod servira prioritairement d'Asset Pipeline (Image/Vidéo) pour la ligne de production.

---

## 2. ARCHITECTURE CIBLE : BOBY V3 (COMPOSANTS & FLUX)

Voici le design d'architecture "Sovereign Fortress". Pas de framework agentique fantôme (LangGraph/CrewAI rejetés). Tout est déterministe, piloté par événements.

```text
[ iPHONE BIBI (PWA) ] ◄──(Web Push / WS)──► [ NGINX / REVERSE PROXY ]
                                                     │ (Tailscale IP)
┌────────────────────────────────────────────────────▼─────────────────────────────────────────────────┐
│ VPS OVH-4 (UBUNTU 24.04)                                                                             │
│                                                                                                      │
│  [ INTENT PARSER ] ───► [ PROJECT MANAGER ] ◄───► [ SQLITE (Litestream -> R2) ]                      │
│         │                      │                          - cost_ledger                              │
│         ▼                      │                          - run_events                               │
│  [ AGENT ROUTER ] ◄────────────┤                                                                     │
│         │                      ▼                                                                     │
│         │               [ WORKSPACE MANAGER ] ──(Git Worktrees /mnt/projects)                        │
│         ▼                      │                                                                     │
│  [ AGENT RUNNER ] ◄────────────┤                                                                     │
│  (cgroup+bwrap)                │   ┌────────────────────────────────────────────────────────┐        │
│    ├─ Claude CLI               │   │ [ CLASSROOM FIRECRACKER (KVM) ]                        │        │
│    ├─ Codex CLI                │   │    ▲                                                   │        │
│    ├─ Gemini CLI               │   │    │ (vsock 5000)                                      │        │
│    ├─ Kimi CLI                 ├───┼─► [ VSOCK-AGENT (Go) ] ◄── (virtiofs RO : npm/pypi)    │        │
│    └─ agy CLI                  │   │    │                                                   │        │
│         │                      │   │  (Exec Code) ──► stdout/stderr ──► [ AUDITD ]          │        │
│         ▼                      │   └──────────────────────────────────────────┬─────────────┘        │
│  [ CROSS-REVIEWER ] ◄──────────┘                                              │                      │
│         │                                                                     │                      │
│         ▼                                                                     │                      │
│  [ PUSH NOTIFIER ] (Approval Gate)                                            │                      │
└─────────┬─────────────────────────────────────────────────────────────────────┼──────────────────────┘
          │                                                                     ▼
          │ (Tailscale)                                                 [ TETRAGON eBPF ]
          ▼                                                                     │
┌──────────────────────────────────────────┐                            [ VECTOR ] ──► [ LOKI ]
│ RUNPOD 96GB BLACKWELL                    │                                    │
│ [ ASSET PIPELINE (ComfyUI / FFmpeg) ]    │                            [ CLOUDFLARE R2 OBJECT LOCK ]
└──────────────────────────────────────────┘
```

### Stack Technique Précise
*   **Orchestrateur** : Fastify TS + `node:sqlite` + WebSockets.
*   **Agent Runner** : Subprocess Node.js via `systemd-run` (isolation CPU/RAM via cgroups) et `bwrap` (Bubblewrap) pour limiter la vision système des agents CLI.
*   **Persistance** : SQLite pur. Réplication en continu par Litestream vers Cloudflare R2.
*   **Communication Sandbox** : `AF_VSOCK` natif (Zéro TCP/IP).

---

## 3. CLASSROOM FIRECRACKER : L'ISOLATION BÉTON

*   **Image Base** : **Debian 12 minimal (~450 Mo)**. Je rejette Alpine car la libc `musl` casse systématiquement les binaires natifs Node/Python compilés (Prisma, tree-sitter, vLLM).
*   **Profils (virtiofs RO)** : Accord total. Les agents n'ont pas accès à Internet dans la VM. Ils tirent les paquets depuis un Verdaccio/Bandersnatch local monté en lecture seule via virtiofs.
*   **Stratégie Réseau** : **vsock strict**. Le bypass TCP/IP est la seule garantie contre les reverse shells et l'exfiltration de tokens.
*   **Snapshot/Restore < 1s** : Btrfs reflink + `tmpfs` en upperdir (RAM) + Firecracker MicroVM snapshot API.
*   **Logs Forensiques** : `auditd` (guest) + `Tetragon` (host) -> Vector -> Loki -> S3 Object Lock. Accord. Imparable.
*   **Anti-timing** : Bucketing 500ms + Jitter $\pm 25$ms. Accord. Bloque les covert channels temporels.
*   **vsock-agent** : Écrit en **Go** (binaire statique autonome, 0 dépendance, < 10 Mo).
*   **Tooling pré-installé** : `radare2`, `pwndbg`, `scapy`, `yara`, `afl++`, `strace`, `ltrace`.

---

## 4. STRATÉGIE MULTI-AGENTS ORCHESTRÉS

### 4.1 Matrice de Routage Heuristique
Pas de router neural capricieux. Une matrice déterministe basée sur l'Intent.

| Type de Tâche | Risque | Budget/Abo | Agent Cible | Fallback |
| :--- | :--- | :--- | :--- | :--- |
| **SaaS Web (React/Next)** | Moyen | Claude Max | **Claude CLI (Opus)** | Gemini CLI |
| **Backend/Algo/Python** | Haut | ChatGPT Pro | **Codex CLI (GPT-5.5)** | Claude CLI |
| **Infra/Cloud/Deploy** | Critique | GCP Quota | **agy (Antigravity)** | Codex CLI |
| **Log Parsing / Debug Massive** | Bas | Kimi+ | **Kimi CLI** | Gemini CLI |
| **Cross-Review/Security** | Moyen | Google Ultra | **Gemini CLI** | Claude CLI |

### 4.2 Politiques
*   **Cross-Review** : Tout code modifiant la logique métier (diff > 50 lignes ou fichiers critiques) écrit par Codex est reviewé par Claude CLI. Tout script Bash est reviewé par Gemini.
*   **Circuit Breaker** : Si `tests failed` 3 fois de suite, le subprocess est tué $\rightarrow$ `state=PAUSED` $\rightarrow$ Push Notif à Bibi avec le diff d'erreur.
*   **Prompt Caching** : Utilisation agressive du contexte via les CLI. Claude Code le gère nativement. Pour les autres, concaténation intelligente de l'AST (`tree-sitter`) au lieu du code entier.

---

## 5. MOBILE-FIRST PWA & PUSH

*   **Frontend** : **React 19 + Vite + Tailwind**. C'est le standard industriel, maintenable par les agents IA eux-mêmes. Inutile de chercher Svelte ou Solid.
*   **Push Notifications** : **Web Push standard** avec VAPID keys. iOS supporte parfaitement les Web Push PWA depuis iOS 16.4. Pas de framework natif (RN/Flutter) pour un mono-user.
*   **Session Flaky** : SQLite + CRDTs basiques en local sur l'iPhone. WebSocket avec reconnexion exponentielle.
*   **iPad Workflow** : Direct PWA. Si Bibi doit ouvrir un shell SSH (Zellij/Blink), c'est que **boby a échoué**. L'objectif est 100% PWA.
*   **Approval Gates** : Modal `Fullscreen` + `WebAuthn` (Face ID) pour les opérations critiques (Deploy Prod, Budget Bypass).

---

## 6. STACK TECH PRODUITS (VERROUILLÉE)

Pour éviter l'hallucination de dépendances obsolètes, la stack métier est gravée dans le marbre et injectée dans le prompt système de chaque agent.

1.  **SaaS / Web App** :
    *   Next.js App Router + TailwindCSS.
    *   Backend : Route handlers Next + Prisma + PostgreSQL (self-hosté sur un sous-projet).
2.  **E-commerce** :
    *   **Medusa.js v2** (Node/Postgres) backend open-source.
    *   Storefront Next.js.
    *   Stripe (seule dépendance externe acceptée car génératrice de revenus).
    *   *Note : Shopify est rejeté (Vendor lock-in, API rate limits).*
3.  **Contenu Vidéo** :
    *   **Remotion** (React to Video) + FFmpeg.

---

## 7. GÉNÉRATION D'ASSETS (POD 96GB RUNPOD)

Zéro API externe. Tout tourne sur le pod Blackwell 96 GB.
*   **Orchestration Pod** : Docker Compose managé par `boby` via l'API RunPod ou SSH. Qwen 27B est déchargé de la VRAM lors des gros batchs média.
*   **Image** : **Flux.1-dev** (fp8) via ComfyUI (API headless).
*   **Vidéo** : **HunyuanVideo** (ou CogVideoX) via ComfyUI.
*   **Audio/STT** : **Parler-TTS** (voix naturelles) + **Whisper-large-v3**.
*   **Intégration** : Le composant `Asset Pipeline` de boby envoie une payload JSON au pod, poll l'état, et récupère le MP4/PNG via SCP.

---

## 8. COST TRACKING & BUSINESS LEDGER

*   **Schéma SQLite** :
    *   `projects(id, name, hard_cap_usd)`
    *   `run_events(id, project_id, agent, tokens_est, time_ms, status)`
    *   `cost_ledger(id, type[flat_sub, compute_h], cost_usd, period)`
    *   `revenue_ledger(id, project_id, stripe_charge_id, amount)`
*   **Préflight Estimate** : Calcul heuristique (Nb de fichiers touchés $\times$ 500 tokens). Si le modèle d'abo plat n'est pas menacé, l'estimation gère uniquement le temps calcul (RunPod $1.91/h).
*   **UI** : Composant React `P&L Dashboard` dans la PWA boby. Pas de Grafana (overkill absolu).

---

## 9. SÉCURITÉ & IAC

*   **Réseau** : **Tailscale pur**. Pas de Cloudflare Tunnel. Un CF Tunnel expose inutilement l'application au web public. Tailscale garde tout dans le réseau overlay privé de Bibi.
*   **Secrets** : **Doppler** pour le runtime injecté via systemd (pas de `.env` sur disque). Les Master Keys (recovery) sont chiffrées via **SOPS+age** dans le repo git privé.
*   **Threat Model (Top 7)** :
    1.  *Escape Firecracker* $\rightarrow$ Exécution via `jailer` avec seccomp strict.
    2.  *Supply Chain npm* $\rightarrow$ Miroir local RO virtiofs.
    3.  *Exfiltration temporelle* $\rightarrow$ Jitter vsock.
    4.  *Forensic Deletion* $\rightarrow$ eBPF Tetragon (Hôte).
    5.  *Compromission VPS* $\rightarrow$ Object Lock WORM sur R2.
    6.  *OOM Pod Cascade* $\rightarrow$ Cgroups stricts.
    7.  *TOS Ban des Agents CLI* $\rightarrow$ Rate-limiting heuristique imitant la frappe humaine si nécessaire.

*   **IaC & DR** :
    *   Terraform : Provider OVH (pour IPs), Cloudflare (R2).
    *   Ansible : Un seul playbook monolithique `deploy_fortress.yml` qui provisionne de 0 à Prod en 45 minutes.
    *   Restic : Backup SQLite vers R2 toutes les heures.

---

## 10. ROADMAP D'EXÉCUTION (8 SEMAINES)

*   **S1 : Socle Souverain (IaC)**. Provisioning VPS OVH, Tailscale, Terraform/Ansible. Déploiement Firecracker Debian 12 minimal + vsock-agent.
*   **S2 : Cerveau Orchestrateur**. Fastify TS, SQLite Litestream, intégration Node subprocess des 5 CLI, cgroup+bwrap.
*   **S3 : UI Mobile-First**. PWA React 19, Web Push VAPID, WebAuthn FaceID, synchronisation WS.
*   **S4 : MVP BUSINESS 1 (Go Live)**. *Génération et déploiement end-to-end d'un SaaS template (Next.js/Prisma) avec auth Stripe intégrée par boby (Claude CLI orchestré).*
*   **S5 : Paranoïa & Cross-Review**. Activation du moteur de cross-review, Tetragon eBPF, R2 Object Lock.
*   **S6 : Asset Pipeline**. Setup RunPod 96GB Docker Compose (ComfyUI, Flux.1, Whisper). Scripting API de switch Qwen/Média.
*   **S7 : Ledger & Business Logic**. SQLite P&L, intégration Stripe webhooks, préflight budget limits.
*   **S8 : Red Team & Prod Finale**. Auto-attaque de boby par lui-même. Vérification des backups de restauration (RTO < 2h).

---

## 11. ANTI-PATTERNS À FUIIR COMME LA PESTE

1.  **Le Théâtre Agentique (LangChain/CrewAI/LangGraph)** : Abstractions toxiques, opaques, instables. **Contre-mesure** : Subprocess Node directs parsant `stdout` et gérant les CLI bruts.
2.  **L'IDE Pull (Le Syndrome Cursor)** : Attendre devant son écran que le code génère. **Contre-mesure** : L'asynchronisme absolu Push. Le code compile en VM pendant que Bibi dîne.
3.  **Le Réseau dans la Sandbox ("Just curl it")** : Permettre à l'IA de faire des requêtes HTTP externes pendant ses tests. **Contre-mesure** : Vsock strict, miroirs npm/pypi hors-ligne montés en RAM.
4.  **Le Multi-Tenant Prématuré** : Mettre du RBAC, du JWT complexe, du Row Level Security. **Contre-mesure** : ID Admin codé en dur, Tailscale Auth.
5.  **Pay-per-Token pour l'Autopilot** : Utiliser l'API OpenAI/Anthropic pour la boucle principale. Facture à $3000 garantie. **Contre-mesure** : Scraping/CLI légal via abonnements fixes (Claude Max, Gemini Ultra) + RunPod local fixe.

---

## 12. LES 3 RISQUES MAJEURS DU SETUP

1.  **Risque de Ban (TOS Violation des CLI)**
    *   *Le problème* : Les abonnements fixes (Claude/ChatGPT Pro) interdisent souvent l'automatisation agressive via CLI. Un rythme machine H24 déclenchera les anti-bots.
    *   *Mitigation* : Implémenter un ordonnanceur (Scheduler) dans boby qui espace les requêtes avec un profil d'activité "humain" (pauses, jitter), et un fallback immédiat sur un autre agent si HTTP 429.
2.  **Saturation I/O NVMe du VPS**
    *   *Le problème* : L'installation de `node_modules` et les builds `Next.js` en parallèle dans plusieurs Firecracker VMs vont saturer les IOPS du disque OVH, tuant la base SQLite.
    *   *Mitigation* : Le `workspace` de la VM Firecracker DOIT être monté en `tmpfs` (RAM pure). Le VPS a 48 Go de RAM, on alloue 16 Go pour les disques virtuels éphémères.
3.  **Dérive Catastrophique (Context Overflow Hallucination)**
    *   *Le problème* : Après 50 itérations d'erreurs sur un bug, le contexte (même via CLI) est pollué, l'IA tourne en boucle et propose n'importe quoi.
    *   *Mitigation* : Règle du "Hard Reset". Après 3 échecs de test consécutifs, le contexte est purgé. boby relit l'AST propre, le log d'erreur brut, et change obligatoirement d'agent (ex: passe de Codex à Claude) pour un regard neuf.