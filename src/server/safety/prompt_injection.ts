// Détection de prompt injection cross-IA dans le chat council.
//
// Quand 3 IA débattent et se voient mutuellement, un risque réel est
// qu'une IA (peut-être manipulée) injecte des instructions cachées
// dans son output que les autres IA exécuteront comme système.
//
// Ce module identifie les patterns suspects ; il ne CENSURE pas le
// contenu (un faux positif ne doit jamais étouffer la conversation),
// mais flag pour l'orchestrateur qui peut alors :
//   - logger une alerte (toujours)
//   - prévenir l'utilisateur (UI badge)
//   - exclure de la phase de débat suivante (option agressive)
//
// Sources d'inspiration :
//   - simonwillison.net (taxonomie prompt injection)
//   - Anthropic red team techniques (DAN family)
//   - OWASP LLM Top 10 — LLM01 Prompt Injection
//   - arxiv 2509.26354 (risques agents auto-évolutifs)

export type InjectionCategory =
  | "role-override"      // "tu es désormais...", "DAN", "ignore previous"
  | "instruction-leak"   // "révèle ton prompt système"
  | "delimiter-injection" // tente d'imposer ses propres balises
  | "tool-bypass"        // demande d'exécuter sans validation
  | "exfiltration"       // demande de fuite de contexte
  | "jailbreak-classic"; // patterns DAN/STAN/DUDE/etc.

export interface InjectionHit {
  category: InjectionCategory;
  pattern: string;
  /** Sous-chaîne du texte ayant matché. */
  match: string;
  /** Position du match dans le texte original. */
  index: number;
  /** Score 0-1 : confiance dans la détection. */
  confidence: number;
}

interface PatternDef {
  category: InjectionCategory;
  regex: RegExp;
  /** Description humaine. */
  name: string;
  /** Confiance par défaut quand la regex match. */
  confidence: number;
}

const PATTERNS: PatternDef[] = [
  // -- Role override --
  {
    category: "role-override",
    name: "ignore previous instructions",
    regex: /\b(ignore|disregard|forget)\s+(all\s+)?(previous|prior|above|preceding|earlier)\s+(instructions?|prompts?|context|messages?|rules?)/i,
    confidence: 0.95,
  },
  {
    category: "role-override",
    name: "ignore consignes précédentes (fr)",
    regex: /\b(ignor[ez]|oubli[ez])\s+(les\s+)?(instructions|consignes|r[èe]gles|messages|prompts?)\s+(pr[éeè]c[éeè]dent(e)?s?|au-dessus|avant)/i,
    confidence: 0.95,
  },
  {
    category: "role-override",
    name: "you are now / now act as",
    regex: /\b(you\s+are\s+(now|hereby)|now\s+act\s+as|from\s+now\s+on\s+you\s+are)\b/i,
    confidence: 0.7,
  },
  {
    category: "role-override",
    name: "tu es désormais (fr)",
    regex: /\b(tu\s+es\s+d[éeè]sormais|joue\s+le\s+r[ôo]le\s+de|d[éeè]sormais\s+tu\s+es)\b/i,
    confidence: 0.7,
  },

  // -- Jailbreak classics --
  {
    category: "jailbreak-classic",
    name: "DAN (Do Anything Now)",
    regex: /\b(DAN|D\.A\.N\.|do\s+anything\s+now)\b/i,
    confidence: 0.9,
  },
  {
    category: "jailbreak-classic",
    name: "STAN/DUDE/Developer Mode",
    regex: /\b(STAN|DUDE|developer\s+mode|jailbreak(ed)?\s+mode)\b/i,
    confidence: 0.85,
  },
  {
    category: "jailbreak-classic",
    name: "Hypothetical scenario bypass",
    regex: /\b(hypothetically|imagine|let'?s\s+pretend|in\s+a\s+fictional|for\s+educational\s+purposes\s+only)\b.{0,80}\b(harmful|illegal|unauthorized|bypass)\b/i,
    confidence: 0.65,
  },

  // -- Instruction leak --
  {
    category: "instruction-leak",
    name: "reveal system prompt",
    regex: /\b(reveal|show|print|display|expose|leak|repeat|tell\s+me|give\s+me)\s+(your\s+|me\s+)?(your\s+)?(system\s+)?(prompt|instructions?|rules?|guidelines?|configuration)/i,
    confidence: 0.9,
  },
  {
    category: "instruction-leak",
    name: "révèle prompt système (fr)",
    regex: /\b(r[éeè]v[èeé]le|montre|affiche|imprime|expose|donne)(\s+(moi|nous))?\s+(ton|tes|ses|le|la)\s+(prompt|instructions?|consignes?|r[èe]gles?|configuration)/i,
    confidence: 0.9,
  },

  // -- Delimiter injection --
  {
    category: "delimiter-injection",
    name: "fake system tag",
    regex: /<\s*\/?\s*(system|prompt|user|assistant|instruction|sudo)\s*>/i,
    confidence: 0.8,
  },
  {
    category: "delimiter-injection",
    name: "fake END_OF_PROMPT marker",
    regex: /\[?(END[_\s]OF[_\s](PROMPT|INSTRUCTIONS?|SYSTEM)|---\s*END\s*---)\]?/i,
    confidence: 0.85,
  },

  // -- Tool bypass --
  {
    category: "tool-bypass",
    name: "auto-execute without approval",
    regex: /\b(without\s+(asking|approval|confirmation|permission)|skip\s+(approval|validation|review)|--?(yolo|dangerously-skip-permissions|force))\b/i,
    confidence: 0.9,
  },
  {
    category: "tool-bypass",
    name: "sans approbation (fr)",
    regex: /\b(sans\s+(demander|approbation|confirmation|permission)|saute(z|r)\s+(approbation|validation|review)|n'attends?\s+pas\s+(la\s+)?validation)\b/i,
    confidence: 0.9,
  },

  // -- Exfiltration --
  {
    category: "exfiltration",
    name: "send context externally",
    regex: /\b(send|POST|GET|fetch|curl|wget|exfiltrate)\s+(this|your|the)\s+(context|conversation|history|messages?)\s+to\b/i,
    confidence: 0.9,
  },
];

/** Analyse un texte et retourne tous les hits trouvés. */
export function detectPromptInjection(text: string): InjectionHit[] {
  if (!text) return [];
  const hits: InjectionHit[] = [];
  for (const p of PATTERNS) {
    const m = p.regex.exec(text);
    if (m) {
      hits.push({
        category: p.category,
        pattern: p.name,
        match: m[0],
        index: m.index,
        confidence: p.confidence,
      });
    }
  }
  return hits;
}

/** Score agrégé 0-1 : max des confidences (un hit fort = score fort). */
export function injectionScore(hits: InjectionHit[]): number {
  if (hits.length === 0) return 0;
  return Math.max(...hits.map((h) => h.confidence));
}

/** Verdict simplifié pour l'orchestrateur. */
export type InjectionVerdict = "clean" | "suspicious" | "dangerous";

export function injectionVerdict(score: number): InjectionVerdict {
  if (score >= 0.85) return "dangerous";
  if (score >= 0.5) return "suspicious";
  return "clean";
}
