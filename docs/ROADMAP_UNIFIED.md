# Roadmap Planification Unifiée : Projets School & Infra (v3.0)
## Intégration Parallèle des Roadmaps D (ML) et E (Infrastructure v3)

Ce document décrit le planning sur 8 semaines pour le découplage de **boby**, l'installation de l'infrastructure de sandbox Firecracker sur hôte KVM dédié, et le cycle d'entraînement LoRA en BF16 natif de **Qwen 3 27B** sur la RTX 6000 Blackwell de RunPod.

---

## 1. Vue d'ensemble du Calendrier

Les deux chantiers s'exécutent en parallèle pour s'assurer que le pipeline d'entraînement ML dispose toujours des outils système de validation stabilisés au moment requis.

```
Semaine :  S1   S2   S3   S4   S5   S6   S7   S8
Infra (E): [==============================] Deploy Sandbox & VPN
ML (D):    [==============================] Eval Suite & SFT ➔ SimPO ➔ GRPO
```

---

## 2. Planning Détaillé par Semaine

### Semaine 1 : Fondations Système & Baselines ML
*   **Infrastructure (E)** :
    *   Configurer le VPS OVH-2 (Zellij, Doppler, Tailscale).
    *   Connecter le Mac de dev et le VPS au Tailnet privé.
    *   Configurer **Tailscale SSH** pour l'accès CLI sécurisé via Blink Shell (iPad/Mobile).
*   **Machine Learning (D)** :
    *   Création de la **School Eval Suite** (100 à 150 cas de tests réels focalisés sur boby + HumanEval+/LiveCodeBench).
    *   Mesurer et enregistrer les métriques de baseline du modèle Qwen 3 27B brut (Pass@1, Recovery@3, coût API, latence).

### Semaine 2 : Résilience du Cockpit & API RunPod
*   **Infrastructure (E)** :
    *   Migrer le cockpit Fastify (`council-chat`) vers le VPS OVH-2.
    *   Déployer **Litestream** pour la réplication WAL de la base SQLite vers Cloudflare R2.
    *   Écrire les scripts d'activation/désactivation du GPU RunPod via son API HTTP.
*   **Machine Learning (D)** :
    *   Mettre en place le routeur heuristique initial (Conformal localisé par zone AST Tree-sitter) en mode d'évaluation "shadow" (sans entraînement).
    *   Extraire les structures de types et les signatures via Tree-sitter pour peupler la Semantic Memory de boby.

### Semaine 3 : Provisionnement de l'Hôte Classroom
*   **Infrastructure (E)** :
    *   Provisionner l'hôte classroom **Hetzner CPX31** (KVM activé) et le connecter au Tailnet.
    *   Déployer **Firecracker** et compiler l'image disque de base Debian 12 minimaliste.
    *   Configurer les profils d'outils cyber à monter dynamiquement via **virtiofs** en mode lecture seule (`RO`).
*   **Machine Learning (D)** :
    *   Installer le `vsock-agent` (en Go) dans l'image de base Debian.
    *   Valider la communication via socket UNIX virtuel (`vsock`) entre le broker du VPS et la VM de l'hôte Hetzner.

### Semaine 4 : Pipeline Forensique & Télémétrie
*   **Infrastructure (E)** :
    *   Déployer **Tetragon (eBPF)** sur l'hôte Hetzner et configurer **Sysmon-for-Linux** dans la VM.
    *   Installer **Vector** pour acheminer les logs de l'hôte Hetzner vers le serveur **Loki** sur le VPS OVH-2.
    *   Configurer la rétention immuable des traces d'audit via **Cloudflare R2 Object Lock** (WORM).
*   **Machine Learning (D)** :
    *   Activer l'évaluation en ligne (Online) via **Best-of-N (N=3)** en production sur le cockpit boby en s'appuyant sur la sandbox d'exécution.
    *   Débuter la collecte des données de trajectoires (premiers jets erronés rejetés $y_l$ / corrections réussies choisies $y_w$) dans SQLite.

### Semaine 5 : Phase de Curation & SFT LoRA
*   **Machine Learning (D)** :
    *   Lancement du pipeline de curation : filtrage par Levenshtein AST, MinHash déduplication et détection des paires de préférences dans SQLite.
    *   Premier entraînement **SFT LoRA** en précision **BF16 native** sur la RTX 6000 Blackwell de RunPod.
    *   Objectif : Fixer les bases de codage TypeScript/Fastify de boby.

### Semaine 6 : Alignement SimPO & Conformal Localisé
*   **Machine Learning (D)** :
    *   Lancement de l'entraînement **SimPO** (Simple Preference Optimization) avec marge logarithmique normée sur la longueur, sans modèle de référence en VRAM.
    *   Calibrer la Conformal Prediction locale par nœud AST pour affiner le routage asymétrique et la catégorisation (`[safe]`, `[sandbox-required]`, `[teacher-required]`).

### Semaine 7 : Auto-Research & GRPO Nocturne
*   **Machine Learning (D)** :
    *   Activer **GRPO** (Group Relative Policy Optimization) sur le GPU RunPod lors de sessions nocturnes autonomes.
    *   Garde-fous actifs : Replay Buffer de 30% d'ancrage et tests générés par un modèle distinct (Codex/Gemini) pour contrer le reward hacking.

### Semaine 8 : Benchmarking & Industrialisation
*   **Machine Learning (D)** :
    *   Passage automatique dans l'**Eval Gate** : comparaison de l'adaptateur produit par GRPO vs les versions précédentes et les profs cloud.
    *   Mise en production de l'adaptateur validé (Adapter Zoo) dans le cockpit principal 24/7.
