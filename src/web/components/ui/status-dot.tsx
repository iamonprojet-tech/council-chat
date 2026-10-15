// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/status-dot.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
import { cn } from "../../lib/cn.ts";

export type Status = "running" | "waiting" | "unread" | "paused" | "error";

const STATUS: Record<Status, { label: string; bg: string }> = {
  running: { label: "en cours", bg: "bg-ink-3" },
  waiting: { label: "attend votre décision", bg: "bg-accent" },
  unread: { label: "fini, non lu", bg: "bg-ok" },
  paused: { label: "en pause", bg: "bg-warn" },
  error: { label: "erreur", bg: "bg-danger" },
};

/** Pastille d'état de 6 px, la seule pastille autorisée ; « en cours » tourne. */
export function StatusDot({ status, className }: { status: Status; className?: string }) {
  const { label, bg } = STATUS[status];
  return (
    <span aria-label={label} className={cn("relative inline-block size-1.5 shrink-0 rounded-[50%]", bg, className)} data-slot="status-dot" role="img">
      {status === "running" && (
        <span className="absolute -inset-[3px] animate-spin rounded-[50%] border-[1.5px] border-ink-3 border-t-transparent motion-reduce:animate-none" />
      )}
    </span>
  );
}
