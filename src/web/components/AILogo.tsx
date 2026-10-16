// Petits logos SVG distinctifs pour chaque IA participante.
// Style Lucide : stroke en currentColor → la couleur vient du parent CSS
// (palette par IA dans styles.css). 24x24 viewBox, taille paramétrable.

interface Props {
  id: string;
  size?: number;
}

export function AILogo({ id, size = 18 }: Props): React.ReactElement {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.9,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };

  // Normalise les variantes de connecteur (ex. "deepseek_api", "grok_api")
  // vers la clé de base pour mapper le bon logo.
  const key = id.replace(/_api$/, "");

  switch (key) {
    case "claude":
      // Sparkle 4 branches — vibe Anthropic
      return (
        <svg {...common}>
          <path d="M12 3 L13.6 10.4 L21 12 L13.6 13.6 L12 21 L10.4 13.6 L3 12 L10.4 10.4 Z" />
        </svg>
      );
    case "codex":
      // Chevron + base — terminal `>_`
      return (
        <svg {...common}>
          <polyline points="5 7 10 12 5 17" />
          <line x1="13" y1="17" x2="20" y2="17" />
        </svg>
      );
    case "gemini":
      // Gem 4 pointes — clin d'œil Gemini
      return (
        <svg {...common}>
          <path d="M12 2.5 L14.8 12 L12 21.5 L9.2 12 Z" />
          <path d="M2.5 12 L12 9.2 L21.5 12 L12 14.8 Z" />
        </svg>
      );
    case "kimi":
      // Croissant lunaire — Moonshot
      return (
        <svg {...common}>
          <path d="M20.5 13.3 A 9 9 0 1 1 10.7 3.5 A 7 7 0 0 0 20.5 13.3 Z" />
        </svg>
      );
    case "opencode":
      // Chevrons de code — OpenCode
      return (
        <svg {...common}>
          <polyline points="8 7 3 12 8 17" />
          <polyline points="16 7 21 12 16 17" />
        </svg>
      );
    case "ollama":
      // Lama stylisé — silhouette simple
      return (
        <svg {...common}>
          <path d="M8 4 L8 9 L6 11 L6 19 L10 19 L10 14 L14 14 L14 19 L18 19 L18 9 C 18 6.5, 16 5, 13 5 L 10 5 Z" />
          <circle cx="10" cy="7.5" r=".5" fill="currentColor" />
        </svg>
      );
    case "deepseek":
      // Vagues — deep
      return (
        <svg {...common}>
          <path d="M2 7 C 5 4, 9 4, 12 7 S 19 10, 22 7" />
          <path d="M2 13 C 5 10, 9 10, 12 13 S 19 16, 22 13" />
          <path d="M2 19 C 5 16, 9 16, 12 19 S 19 22, 22 19" />
        </svg>
      );
    case "grok":
      // X — clin d'œil xAI / Grok
      return (
        <svg {...common}>
          <line x1="5" y1="5" x2="19" y2="19" />
          <line x1="19" y1="5" x2="5" y2="19" />
        </svg>
      );
    case "minimax":
      // Chevrons opposés — « min/max »
      return (
        <svg {...common}>
          <polyline points="7 8 3 12 7 16" />
          <polyline points="17 8 21 12 17 16" />
          <line x1="11" y1="6" x2="13" y2="18" />
        </svg>
      );
    case "mock":
      // Robot/bot — square face avec antenne
      return (
        <svg {...common}>
          <rect x="5" y="8" width="14" height="11" rx="2.5" />
          <line x1="12" y1="4" x2="12" y2="8" />
          <circle cx="12" cy="3.5" r="1" />
          <circle cx="9.5" cy="13" r="1" fill="currentColor" />
          <circle cx="14.5" cy="13" r="1" fill="currentColor" />
        </svg>
      );
    default:
      // Fallback : pastille
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="6" />
        </svg>
      );
  }
}
