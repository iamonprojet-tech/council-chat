// Fournisseur (provider) par connecteur — métadonnée stable, non mesurée.
// « Mes IA » (Settings/Council.tsx) n'affiche que les connecteurs listés ici.
export const CONNECTOR_PROVIDER: Record<string, string> = {
  claude: "Anthropic",
  codex: "OpenAI",
  gemini: "Google",
  kimi: "Moonshot AI",
  opencode: "OpenCode (modèles gratuits)",
  deepseek_api: "DeepSeek",
  grok_api: "xAI",
  glm_api: "Zhipu AI (Z.ai)",
  minimax: "MiniMax",
  mistral_api: "Mistral AI",
  qwen_api: "Alibaba Cloud",
  llama_api: "Meta",
  "boby-local": "Local (vLLM)",
};
