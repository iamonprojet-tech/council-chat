import { moneyDetail } from "../lib/money.ts";
import { useMoney } from "../lib/useMoney.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";

/** Origine et taux consultables au clavier comme au toucher. */
export function Money({ amount, from = "USD", estimated = false }: { amount: number; from?: string; estimated?: boolean }): React.ReactElement {
  const shown = useMoney().show(amount, from);
  const detail = moneyDetail(shown);
  const text = `${shown.text}${estimated || shown.estimate ? " estimé" : ""}`;
  if (!detail) return <>{text}</>;
  return <Popover>
    <PopoverTrigger className="v2-quiet num" aria-label={`${text} — détail de conversion`}>{text}{shown.unconverted && " · taux indisponible"}</PopoverTrigger>
    <PopoverContent>{detail}</PopoverContent>
  </Popover>;
}
