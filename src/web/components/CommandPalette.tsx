// Stub temporaire CommandPalette — sera implémenté par Antigravity
// dans la Phase UI 2 (⌘K palette).
//
// Pour l'instant, retourne null. Importé par App.tsx pour que le
// projet compile pendant que les autres branches travaillent dessus.

import type { ReactElement } from "react";

interface Props {
  open?: boolean;
  onClose?: () => void;
  // Tous props acceptés en attendant la vraie API.
  [key: string]: unknown;
}

export function CommandPalette(_props: Props): ReactElement | null {
  return null;
}
