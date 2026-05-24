# Comparatif des Tarifs et Modèles du Conseil — Mai 2026

Ce document dresse un état comparatif des 10 membres du conseil (3 fixes et 7 du pool dynamique) avec leurs tarifs officiels, leurs versions de modèle et leurs fournisseurs respectifs constatés en **mai 2026**.

## Synthèse Comparée (Tarifs pour 1 Million de tokens)

| Connecteur | Nom Affiché | Fournisseur | Modèle / Version Cible | Coût Input (1M) | Coût Output (1M) | Type |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `claude` | Claude | Anthropic | Claude 3.5 Sonnet | $3.00 | $15.00 | CLI / API |
| `codex` | Codex | OpenAI | GPT-4o | $2.50 | $10.00 | CLI / API |
| `gemini` | Gemini | Google | Gemini 1.5 Pro | $1.25 | $5.00 | CLI / API |
| `kimi` | Kimi | Moonshot AI | Moonshot-v1 | $15.00 | $15.00 | CLI / API |
| `deepseek_api` | DeepSeek | DeepSeek | DeepSeek-V4-Pro | $0.435 | $0.87 | HTTP / API |
| `grok_api` | Grok | xAI | Grok 4.3 | $1.25 | $2.50 | HTTP / API |
| `mistral_api` | Mistral | Mistral AI | Codestral 25.x | $1.00 | $3.00 | HTTP / SDK |
| `qwen_api` | Qwen | Alibaba Cloud | Qwen3.6-Plus | $0.50 | $1.50 | HTTP / API |
| `llama_api` | Llama | Meta (Together/Groq) | Llama 4 Scout (17B) | $0.20 | $0.20 | HTTP / API |
| `boby-local` | boby-local | Local (vLLM) | Qwen3.6-27B + LoRA | Gratuit | Gratuit | HTTP / Local |

---

## Détails par Connecteur

### 1. Claude (`claude`)
*   **Fournisseur** : Anthropic
*   **Modèle** : Claude 3.5 Sonnet
*   **Intégration** : Appels CLI (`claude`) pour l'exécution locale d'agents et le débat.
*   **Rôle** : Membre du Conseil Fixe. Sert de juge par défaut au Round 3.

### 2. Codex (`codex`)
*   **Fournisseur** : OpenAI
*   **Modèle** : GPT-4o
*   **Intégration** : CLI officiel.
*   **Rôle** : Membre du Conseil Fixe.

### 3. Gemini (`gemini`)
*   **Fournisseur** : Google
*   **Modèle** : Gemini 1.5 Pro
*   **Intégration** : CLI officiel `gemini` avec option `--skip-trust`.
*   **Rôle** : Membre du Conseil Fixe.

### 4. Kimi (`kimi`)
*   **Fournisseur** : Moonshot AI
*   **Modèle** : Moonshot-v1
*   **Intégration** : CLI officiel.
*   **Rôle** : Membre du Pool Dynamique.

### 5. DeepSeek (`deepseek_api`)
*   **Fournisseur** : DeepSeek
*   **Modèle** : DeepSeek-V4-Pro (remplace `deepseek-chat` / V3 legacy)
*   **Intégration** : HTTP standard, compatible OpenAI, support du streaming natif.
*   **Variable d'environnement** : `DEEPSEEK_API_KEY`
*   **Rôle** : Membre du Pool Dynamique.

### 6. Grok (`grok_api`)
*   **Fournisseur** : xAI
*   **Modèle** : Grok 4.3 (remplace Grok 4.1 Fast et Grok 3 retirés le 15 mai 2026)
*   **Intégration** : HTTP standard, compatible OpenAI, support du streaming.
*   **Variable d'environnement** : `XAI_API_KEY`
*   **Rôle** : Membre du Pool Dynamique.

### 7. Mistral (`mistral_api`)
*   **Fournisseur** : Mistral AI
*   **Modèle** : Codestral 25.x (via l'alias `codestral-latest`)
*   **Intégration** : SDK officiel `@mistralai/mistralai` (v2+), support du streaming.
*   **Variable d'environnement** : `MISTRAL_API_KEY`
*   **Rôle** : Membre du Pool Dynamique.

### 8. Qwen (`qwen_api`)
*   **Fournisseur** : Alibaba Cloud (DashScope Studio)
*   **Modèle** : Qwen3.6-Plus
*   **Intégration** : HTTP standard compatible OpenAI, endpoint DashScope international/chinois.
*   **Variable d'environnement** : `DASHSCOPE_API_KEY`
*   **Rôle** : Membre du Pool Dynamique.

### 9. Llama (`llama_api`)
*   **Fournisseur** : Meta (opéré via Together AI ou Groq)
*   **Modèle** : Llama 4 Scout (17B Mixture-of-Experts)
*   **Intégration** : Chargement dynamique du provider. Si `TOGETHER_API_KEY` est disponible, interroge l'API Together. Sinon, bascule sur Groq avec `GROQ_API_KEY`.
*   **Variables d'environnement** : `TOGETHER_API_KEY` ou `GROQ_API_KEY`
*   **Rôle** : Membre du Pool Dynamique.

### 10. boby-local (`boby-local`)
*   **Fournisseur** : Local (vLLM)
*   **Modèle** : Qwen3.6-27B + LoRA fine-tuné pour boby-code
*   **Intégration** : Wrapper HTTP autour de l'adaptateur MCP `BobyLocalAdapter` défini dans `src/server/mcp/gateway/adapters/boby_local.ts`. Non streaming.
*   **Variable d'environnement** : `BOBY_LOCAL_VLLM_URL`
*   **Rôle** : Membre du Pool Dynamique.
