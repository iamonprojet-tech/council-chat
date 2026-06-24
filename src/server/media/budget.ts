// PR-OMEGA PR-2 v0.87.0 — Budget tracking et cap (per-user).
//
// Cap par défaut : $10/jour, $200/mois. Surrideable via /api/media/budget.
// Reset automatique au changement de jour / mois.

import { db } from "../db.ts";

export interface BudgetRow {
  user_id: string;
  daily_cap_usd: number;
  monthly_cap_usd: number;
  spent_today_usd: number;
  spent_month_usd: number;
  last_reset_day: string;       // "2026-05-25"
  last_reset_month: string;     // "2026-05"
}

interface DbRow {
  user_id: string;
  daily_cap_usd: number;
  monthly_cap_usd: number;
  spent_today_usd: number;
  spent_month_usd: number;
  last_reset_day: string;
  last_reset_month: string;
}

const DEFAULT_DAILY = 10;
const DEFAULT_MONTHLY = 200;

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function monthIso(): string {
  return new Date().toISOString().slice(0, 7);
}

function rowToBudget(r: DbRow): BudgetRow {
  return {
    user_id: r.user_id,
    daily_cap_usd: r.daily_cap_usd,
    monthly_cap_usd: r.monthly_cap_usd,
    spent_today_usd: r.spent_today_usd,
    spent_month_usd: r.spent_month_usd,
    last_reset_day: r.last_reset_day,
    last_reset_month: r.last_reset_month,
  };
}

function ensureBudget(user_id: string): BudgetRow {
  const row = db
    .prepare("SELECT * FROM media_budget WHERE user_id=?")
    .get(user_id) as unknown as DbRow | undefined;
  const today = todayIso();
  const month = monthIso();

  if (!row) {
    db.prepare(
      `INSERT INTO media_budget
       (user_id, daily_cap_usd, monthly_cap_usd, spent_today_usd, spent_month_usd, last_reset_day, last_reset_month)
       VALUES (?,?,?,?,?,?,?)`,
    ).run(user_id, DEFAULT_DAILY, DEFAULT_MONTHLY, 0, 0, today, month);
    return {
      user_id,
      daily_cap_usd: DEFAULT_DAILY,
      monthly_cap_usd: DEFAULT_MONTHLY,
      spent_today_usd: 0,
      spent_month_usd: 0,
      last_reset_day: today,
      last_reset_month: month,
    };
  }

  // Auto-reset si jour/mois changé
  let { spent_today_usd, spent_month_usd, last_reset_day, last_reset_month } = row;
  let mustUpdate = false;
  if (last_reset_day !== today) {
    spent_today_usd = 0;
    last_reset_day = today;
    mustUpdate = true;
  }
  if (last_reset_month !== month) {
    spent_month_usd = 0;
    last_reset_month = month;
    mustUpdate = true;
  }
  if (mustUpdate) {
    db.prepare(
      `UPDATE media_budget
       SET spent_today_usd=?, spent_month_usd=?, last_reset_day=?, last_reset_month=?
       WHERE user_id=?`,
    ).run(spent_today_usd, spent_month_usd, last_reset_day, last_reset_month, user_id);
  }
  return rowToBudget({
    ...row,
    spent_today_usd,
    spent_month_usd,
    last_reset_day,
    last_reset_month,
  });
}

export function getBudget(user_id: string): BudgetRow {
  return ensureBudget(user_id);
}

export function setCaps(
  user_id: string,
  caps: { daily_cap_usd?: number; monthly_cap_usd?: number },
): BudgetRow {
  ensureBudget(user_id);
  const sets: string[] = [];
  const vals: number[] = [];
  if (typeof caps.daily_cap_usd === "number" && caps.daily_cap_usd >= 0) {
    sets.push("daily_cap_usd=?");
    vals.push(caps.daily_cap_usd);
  }
  if (typeof caps.monthly_cap_usd === "number" && caps.monthly_cap_usd >= 0) {
    sets.push("monthly_cap_usd=?");
    vals.push(caps.monthly_cap_usd);
  }
  if (sets.length > 0) {
    db.prepare(`UPDATE media_budget SET ${sets.join(", ")} WHERE user_id=?`).run(
      ...vals,
      user_id,
    );
  }
  return getBudget(user_id);
}

export interface BudgetCheck {
  allow: boolean;
  reason?: string;
  budget: BudgetRow;
}

/** Vérifie avant de lancer une génération. */
export function checkBudget(user_id: string, cost_usd: number): BudgetCheck {
  const b = ensureBudget(user_id);
  if (b.spent_today_usd + cost_usd > b.daily_cap_usd) {
    return {
      allow: false,
      reason: `daily cap exceeded (${(b.spent_today_usd + cost_usd).toFixed(2)} > ${b.daily_cap_usd})`,
      budget: b,
    };
  }
  if (b.spent_month_usd + cost_usd > b.monthly_cap_usd) {
    return {
      allow: false,
      reason: `monthly cap exceeded (${(b.spent_month_usd + cost_usd).toFixed(2)} > ${b.monthly_cap_usd})`,
      budget: b,
    };
  }
  return { allow: true, budget: b };
}

/**
 * RÉSERVE atomiquement le coût AVANT la génération (fix audit TOCTOU).
 * `checkBudget` (lecture) puis `recordSpend` (écriture, minutes plus tard)
 * laissaient N requêtes concurrentes passer toutes le cap. Ici l'UPDATE
 * conditionnel `WHERE spent+cost <= cap` est atomique : une seule transaction
 * SQLite gagne la capacité restante, les autres voient changes=0 (refus).
 * Rembourser via `refundSpend` si la génération échoue (modèle "facture au succès").
 */
export function reserveSpend(user_id: string, cost_usd: number): BudgetCheck {
  const b = ensureBudget(user_id); // applique d'abord les resets jour/mois
  const res = db
    .prepare(
      `UPDATE media_budget
       SET spent_today_usd = spent_today_usd + ?, spent_month_usd = spent_month_usd + ?
       WHERE user_id = ?
         AND spent_today_usd + ? <= daily_cap_usd
         AND spent_month_usd + ? <= monthly_cap_usd`,
    )
    .run(cost_usd, cost_usd, user_id, cost_usd, cost_usd);
  if (res.changes === 0) {
    const reason =
      b.spent_today_usd + cost_usd > b.daily_cap_usd
        ? `daily cap exceeded (${(b.spent_today_usd + cost_usd).toFixed(2)} > ${b.daily_cap_usd})`
        : `monthly cap exceeded (${(b.spent_month_usd + cost_usd).toFixed(2)} > ${b.monthly_cap_usd})`;
    return { allow: false, reason, budget: b };
  }
  return { allow: true, budget: getBudget(user_id) };
}

/** Rembourse une réservation (génération échouée). Ne descend jamais sous 0. */
export function refundSpend(user_id: string, cost_usd: number): BudgetRow {
  db.prepare(
    `UPDATE media_budget
     SET spent_today_usd = MAX(0, spent_today_usd - ?),
         spent_month_usd = MAX(0, spent_month_usd - ?)
     WHERE user_id = ?`,
  ).run(cost_usd, cost_usd, user_id);
  return getBudget(user_id);
}

/** Inscrit le cost après génération (succès ou échec de l'invocation). */
export function recordSpend(user_id: string, cost_usd: number): BudgetRow {
  ensureBudget(user_id);
  db.prepare(
    `UPDATE media_budget
     SET spent_today_usd=spent_today_usd+?, spent_month_usd=spent_month_usd+?
     WHERE user_id=?`,
  ).run(cost_usd, cost_usd, user_id);
  return getBudget(user_id);
}

export function _resetForTest(): void {
  db.exec("DELETE FROM media_budget");
}
