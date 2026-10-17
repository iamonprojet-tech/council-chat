import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useUIStore } from "../store/uiStore.ts";
import { parseFxReply, showMoney, type FxRates } from "./money.ts";

const Rates = createContext<FxRates | null | undefined>(undefined);

/** Un relevé partagé par les vues ; aucun montant serveur n'est modifié. */
export function MoneyProvider({ children }: { children: ReactNode }): React.ReactElement {
  const currency = useUIStore((s) => s.currency);
  const [fx, setFx] = useState<FxRates | null | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    setFx(undefined);
    fetch("/api/fx/rates", { credentials: "same-origin", signal: controller.signal })
      .then((r) => r.ok ? r.json() : null).then((raw: unknown) => {
        if (!controller.signal.aborted) setFx(parseFxReply(raw).fx);
      }).catch(() => { if (!controller.signal.aborted) setFx(null); });
    return () => controller.abort();
  }, [currency]);
  return <Rates.Provider value={fx}>{children}</Rates.Provider>;
}

export function useMoney() {
  const currency = useUIStore((s) => s.currency);
  const fx = useContext(Rates);
  return { fx, show: (amount: number, from = "USD", precision: 2 | 4 = 2) => showMoney(amount, from, fx === undefined ? from : currency ?? from, fx ?? null, undefined, precision) };
}
