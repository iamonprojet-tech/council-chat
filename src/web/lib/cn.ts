// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/lib/utils.ts,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Tailles de texte de boby (styles/tokens.css). Sans elles, tailwind-merge prend
// `text-ui` pour une couleur et le retire à côté de `text-ink-2`.
const twMerge = extendTailwindMerge({
  extend: { theme: { text: ["micro", "meta", "ui", "body", "section", "title", "deliverable"] } },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
