// Agrégat persistant des coûts de conversation sur sept jours civils UTC.
// La source est `messages`, y compris ceux des conversations archivées.

import { db } from "../db.ts";
import {
  aggregateEstimatedCostsByUtcDay,
  type CostMessage,
  type SevenDayUsageSummary,
} from "../../web/lib/pricing.ts";

const DAY_MS = 86_400_000;

export function getSevenDayUsage(now?: Date): SevenDayUsageSummary {
  if (now === undefined) now = new Date();
  const todayStart = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const from = new Date(todayStart - 6 * DAY_MS).toISOString();
  const until = new Date(todayStart + DAY_MS).toISOString();
  const messages = db.prepare(
    `SELECT conversation_id, role, author_id, content, status, created_at
       FROM messages
      WHERE created_at >= ? AND created_at < ?
      ORDER BY conversation_id, created_at, rowid`,
  ).all(from, until) as CostMessage[];
  // Import direct de la fonction du compteur Session : aucune seconde table
  // de tarifs et aucune divergence d'arrondi dans la couche données.
  const days = aggregateEstimatedCostsByUtcDay(messages, now);
  return {
    basis: "persisted_messages_estimate_v1",
    timezone: "UTC",
    days,
    totalEstimatedUsd: days.reduce((total, day) => total + day.estimatedUsd, 0),
  };
}
