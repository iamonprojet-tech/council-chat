"""Durable, per-phase reservations for paid chat attempts, including retries."""

import asyncio
import json
import math
import random
import sqlite3
from decimal import Decimal, ROUND_CEILING
from pathlib import Path

from common import chat_completion, estimate_tokens


NANOS = 1_000_000_000


def nanodollars(usd):
    if not math.isfinite(usd) or usd < 0:
        raise ValueError("Coût ou plafond Classroom invalide")
    return int((Decimal(str(usd)) * NANOS).to_integral_value(rounding=ROUND_CEILING))


def price(provider, input_tokens, output_tokens):
    # Tarif par million de jetons, en USD.
    if any(not math.isfinite(rate) or rate < 0 for rate in (provider.input_per_mtok, provider.output_per_mtok)):
        raise ValueError("Tarif Classroom invalide")
    return (input_tokens * provider.input_per_mtok + output_tokens * provider.output_per_mtok) / 1_000_000


def token_count(usage, key, fallback):
    value = usage.get(key)
    return value if type(value) is int and value >= 0 else fallback


class BudgetLimit(Exception):
    pass


class PhaseBudget:
    def __init__(self, path: Path, limit: float, previous: float):
        self.limit = nanodollars(limit)
        path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(str(path) + '.budget.sqlite', isolation_level=None)
        self.db.execute('CREATE TABLE IF NOT EXISTS budget (id INTEGER PRIMARY KEY, nanos INTEGER NOT NULL)')
        self.db.execute('INSERT OR IGNORE INTO budget VALUES (1, ?)', (nanodollars(previous),))
        self.changed = asyncio.Condition()
        self.inflight = 0

    @property
    def spent(self):
        return self.db.execute('SELECT nanos FROM budget WHERE id=1').fetchone()[0] / NANOS

    async def call(self, provider, messages, *, temperature, max_tokens, retries, parse):
        input_text = json.dumps(messages, ensure_ascii=False)
        # Borne prudente en octets, plus l'enveloppe des messages ; la limite de
        # sortie est celle passée au fournisseur. Les compteurs retournés priment.
        input_bound = len(input_text.encode('utf-8')) + 64 + 16 * len(messages)
        reserve = nanodollars(price(provider, input_bound, max_tokens))
        attempts_cost = 0
        for attempt in range(retries + 1):
            async with self.changed:
                while not self.db.execute('UPDATE budget SET nanos=nanos+? WHERE id=1 AND nanos+?<=?',
                                          (reserve, reserve, self.limit)).rowcount:
                    if not self.inflight:
                        raise BudgetLimit('Plafond Classroom atteint avant appel')
                    await self.changed.wait()
                self.inflight += 1
            # Si l'appel est interrompu, son coût est inconnu. Sa réservation
            # reste en base, y compris si le processus meurt avant régularisation.
            charged = reserve
            try:
                text, usage = await asyncio.to_thread(chat_completion, provider, messages,
                                                      temperature=temperature, max_tokens=max_tokens)
                charged = nanodollars(price(provider, token_count(usage, 'prompt_tokens', estimate_tokens(input_text)),
                                            token_count(usage, 'completion_tokens', estimate_tokens(text))))
                value = parse(text)
                return value, text, usage, (attempts_cost + charged) / NANOS
            except Exception:
                if attempt == retries:
                    raise
            finally:
                async with self.changed:
                    self.db.execute('UPDATE budget SET nanos=nanos+? WHERE id=1', (charged - reserve,))
                    self.inflight -= 1
                    self.changed.notify_all()
            attempts_cost += charged
            await asyncio.sleep(2**attempt + random.random())
