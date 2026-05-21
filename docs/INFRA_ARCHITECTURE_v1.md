# Spécification Technique d'Infrastructure : Architecture E (v3 Finale)
## "The Sovereign Fortress" — Cockpit 24/7, Classroom Dédiée KVM & Blackwell 96 Go

Cette spécification définit l'infrastructure système finale du cockpit **boby**, garantissant un hébergement résilient 24/7 sur VPS OVH, une isolation physique de type "Air-gap" sur hôte KVM dédié, et l'inférence/entraînement de l'élève IA **Qwen 3 27B** en BF16 natif.

---

## 1. Topologie Matérielle & Rôles des Hôtes

### 1.1 VPS Always-On (OVH VPS-2)
*   **Ressources** : 6 vCores, 12 Go RAM, 100 Go SSD + 50 Go disque additionnel.
*   **Services hébergés** :
    *   Orchestrateur Fastify (`council-chat`) sur port local `3000`.
    *   Base SQLite (`data/council.sqlite` via `node:sqlite`) + Litestream répliquant le WAL SQLite vers Cloudflare R2 (rétention continue).
    *   Reverse Proxy Caddy.
    *   MLflow Model Registry local.
    *   Loki local (stockage des logs forensiques).
    *   Zellij + Tailscale SSH pour l'accès CLI persistant et sécurisé depuis iPad/Mobile.
    *   **Classroom Broker** : Daemon Node.js/Go qui gère l'orchestration de la classroom et expose une API de contrôle sécurisée.

### 1.2 GPU Host (RunPod - RTX PRO 6000 Workstation Blackwell - 96 Go GDDR7)
*   **Ressources** : 16 vCPUs (AMD EPYC 9355P), 282 Go RAM, 120 Go disque local + 750 Go volume "/workspace".
*   **Rôle** : Inférence (vLLM) et Entraînement ML.
*   **VRAM Allocation** :
    *   Le modèle Qwen 3 27B est chargé en **BF16 natif** (~54 Go statique).
    *   Pas de quantification dégradante (ni AWQ, ni NF4 4-bit) au service de la précision maximale.
    *   Les 42 Go de VRAM restants sont alloués aux gradients d'entraînement **LoRA BF16** et au KV-cache contextuel (jusqu'à 32k+ tokens).
*   **Virtualisation /dev/kvm** : N'héberge **PAS** la classroom Firecracker (KVM imbriqué indisponible dans le conteneur RunPod managé ; risque d'exfiltration des poids et tokens de /workspace en cas de root escape).

### 1.3 Classroom Host Dédié (Hetzner Cloud CPX31)
*   **Ressources** : 4 vCPUs AMD EPYC (dédiés), 8 Go RAM, 80 Go SSD.
*   **Rôle** : Hébergement exclusif des micro-VMs Firecracker (nested virtualization KVM activée).
*   **Sécurité** : Hôte totalement isolé du pod GPU et du VPS, connecté uniquement via le Tailnet privé.

---

## 2. Spécification de la Classroom Blindée (Air-gap & vsock)

```
[ VPS (Classroom-Broker) ] ──(Tailscale VPN)──► [ HÔTE HETZNER KVM ]
                                                       │
                                                       ▼ (Firecracker Jailer)
                                                [ MICRO-VM GUEST ]
                                                - vsock-agent (Port 5000)
                                                - virtiofs (Mounts RO)
                                                - Zero TCP/IP Stack
```

### 2.1 Isolation Réseau & vsock
*   La micro-VM Firecracker est démarrée **sans aucune interface réseau virtuelle externe** (pas de pont, pas d'IP).
*   Toute communication avec l'hôte Hetzner s'effectue via un canal virtuel **vsock** (AF_VSOCK) natif KVM/Firecracker.
*   Un démon Go ultra-léger (`vsock-agent`) s'exécute en tâche de fond dans la VM au démarrage, écoute sur le port vsock `5000`, reçoit le code à exécuter envoyé par le `classroom-broker`, l'exécute localement dans un sous-shell cloisonné, et renvoie `stdout`/`stderr` et le code de sortie.

### 2.2 Montage Modulaire par Profils (virtiofs Read-Only)
Au lieu d'une image disque volumineuse et monolithique, la classroom utilise un disque de base minimal Debian 12 (~500 Mo) et monte dynamiquement des répertoires de dépendances et d'outils cyber en lecture seule via **virtiofs** selon le type de tâche demandé par boby :
*   `/mnt/pypi` & `/mnt/npm` : Accès aux miroirs de paquets locaux alimentés hors-ligne (Verdaccio et Bandersnatch).
*   **Profil reversing** : Ghidra (headless), radare2, pwndbg, yara.
*   **Profil netlab** : scapy, tcpdump.
*   **Profil fuzz** : afl++, libFuzzer.

### 2.3 Snapshot & Restauration Instantanée (< 500ms)
*   **OverlayFS en RAM** : La couche d'écriture de la VM est dirigée vers `/dev/shm` (tmpfs).
*   **Procédure de purge** : En fin de session, l'hôte Hetzner tue le processus Firecracker, nettoie le dossier de cache en RAM, et recharge instantanément le snapshot mémoire propre via l'API Firecracker en moins de 500ms.

---

## 3. Télémétrie et Logging Forensique en 3 Couches

Pour parer au risque d'effacement ou d'altération des traces par un agent ayant obtenu l'accès root dans la VM, la journalisation est fragmentée et stockée de manière immuable :

| Couche | Technologie | Rôle |
| :--- | :--- | :--- |
| **1. Guest (Interne)** | `auditd` + `Sysmon-for-Linux 1.5.2` | Enregistre l'historique des commandes, modifications de fichiers et élévations de privilèges au sein de la VM. |
| **2. Host (Externe)** | `Tetragon 1.7.0` (eBPF) + Firecracker `jailer` logs | Surveille les appels système KVM à l'extérieur de la VM (impossible à masquer ou à modifier depuis la VM). |
| **3. Agrégation & Immuabilité** | Vector ➔ Loki (VPS) + **Cloudflare R2 Object Lock** (WORM) | Vector achemine les logs en temps réel. Les logs forensiques critiques sont stockés dans un bucket R2 configuré avec un verrouillage d'objet (Object Lock) de 7 jours, empêchant toute modification ou suppression des preuves (même si le VPS est compromis). |

---

## 4. Modèle de Menace Consolidé (7 Filles Majeures)

1.  **Escape Firecracker / vsock 0-day** : Compromission de l'hôte Hetzner par faille KVM/VMM.
    *   *Mitigation* : Exécution via `jailer` avec profil seccomp restrictif et UID/GID non-privilégié. Rien de sensible (poids ML, secrets API) n'est stocké sur l'hôte Hetzner.
2.  **GPU Side-channel / Saturation CPU** : Fuite de données via la mémoire GPU.
    *   *Mitigation* : **Aucun accès GPU** pour la classroom. Inférence exclusive sur CPU.
3.  **Supply Chain pip/npm/cargo** : Injection de dépendances malveillantes.
    *   *Mitigation* : Aucun accès WAN. Montage virtiofs strict en lecture seule (`RO`) des miroirs locaux.
4.  **Empoisonnement des Mirrors** : Corruption des paquets en amont.
    *   *Mitigation* : Scan YARA et contrôle d'intégrité (checksums) avant synchronisation des miroirs.
5.  **Exfiltration Temporelle (Covert Timing Channel)** : Modulation de la latence de réponse.
    *   *Mitigation* : Bucketing des temps de réponse (paliers de 500ms) et injection d'un jitter de $\pm 25\text{ms}$.
6.  **Forensic Blind Spot** : Effacement des journaux de traces système par l'agent.
    *   *Mitigation* : Capture hors-VM par eBPF (Tetragon) et stockage immuable via Cloudflare R2 Object Lock.
7.  **Compromission VPS** : Vol des jetons API et clés secrètes.
    *   *Mitigation* : Injection des secrets au démarrage via Doppler (pas de fichiers `.env` en clair), pare-feu fermé et Cloudflare Access MFA.

---

## 5. Estimation Financière Mensuelle Corrigée (v3)

| Service / Hôte | Spécifications | Coût mensuel |
| :--- | :--- | :---: |
| **VPS (OVH VPS-2)** | 6 vCores, 12 Go RAM (Déjà provisionné) | **0.00 $** |
| **Classroom Host (Hetzner CPX31)** | 4 vCPUs Dedicated, 8 Go RAM (Nested KVM) | ~13.00 $ |
| **GPU Host (RunPod)** | RTX PRO 6000 Workstation (96 Go) - ~3h/jour à 1.89$/h | ~170.00 $ |
| **Cloudflare R2 / S3** | Backups Litestream + Loki Object Lock | 0.00 $ (Tiers gratuit) |
| **VPN & Tunneling** | Tailscale + Cloudflare Access | 0.00 $ (Tiers gratuit) |
| **Total Estimé** | **Architecture E v3 souveraine** | **~183.00 $ / mois** |

---

## 6. Roadmap d'Infrastructure de Transition (Roadmap E v3)

*   **Semaine 1** : Configuration VPS OVH-2 (Tailscale, Zellij, Doppler/SOPS).
*   **Semaine 2** : Provisionnement et configuration de l'hôte classroom **Hetzner CPX31** (Tailscale VPN, KVM check, installation Firecracker).
*   **Semaine 3** : Configuration des miroirs locaux (Bandersnatch/Verdaccio) et du daemon `vsock-agent` dans l'image de base minimaliste Debian.
*   **Semaine 4** : Déploiement de la stack forensique (Sysmon ➔ Tetragon ➔ Vector ➔ Loki/R2 Object Lock).
*   **Semaine 5** : Écriture du `classroom-broker` sur le VPS et intégration du cycle de vie du GPU (start/stop API RunPod).
*   **Semaine 6** : Validation globale de la sécurité (Tests d'intrusion automatisés et validation de l'Oracle en production).
