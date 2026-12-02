"""Régressions Classroom : aucun transport réseau, compteurs fournisseur synthétiques."""

import asyncio
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'classroom' / 'scripts'))
import extract_dataset
import phase_budget


class BudgetTest(unittest.IsolatedAsyncioTestCase):
    async def test_parallel_teachers_and_judges_resume_and_account_for_returned_usage(self):
        provider = SimpleNamespace(input_per_mtok=0, output_per_mtok=1000)
        with tempfile.TemporaryDirectory() as tmp:
            for name, tokens in [('teachers', 10), ('judges', 512)]:
                path = Path(tmp) / name
                limit = tokens * .001
                ledger = phase_budget.PhaseBudget(path, limit, 0)
                notes = []
                lock = threading.Lock()

                def transport(*args, **kwargs):
                    with lock:
                        notes.append(kwargs['max_tokens'])
                    time.sleep(.025)
                    return 'OK', {'prompt_tokens': 0, 'completion_tokens': tokens}

                async def call():
                    return await ledger.call(provider, [], temperature=0, max_tokens=tokens, retries=0, parse=str)

                with patch.object(phase_budget, 'chat_completion', side_effect=transport):
                    results = await asyncio.gather(*(call() for _ in range(4)), return_exceptions=True)
                    self.assertEqual(len(notes), 1)
                    self.assertEqual(sum(isinstance(r, phase_budget.BudgetLimit) for r in results), 3)
                    self.assertEqual(ledger.spent, limit)
                    ledger.db.close()
                    ledger = phase_budget.PhaseBudget(path, limit, limit)
                    with self.assertRaises(phase_budget.BudgetLimit):
                        await call()
                    self.assertEqual(ledger.spent, limit)
                    ledger.db.close()

    async def test_usage_parse_failure_and_uncertain_transport(self):
        provider = SimpleNamespace(input_per_mtok=0, output_per_mtok=1000)
        with tempfile.TemporaryDirectory() as tmp:
            ledger = phase_budget.PhaseBudget(Path(tmp) / 'usage', 1, 0)
            with patch.object(phase_budget, 'chat_completion', side_effect=[
                ('same', {'completion_tokens': 10}), ('same', {'completion_tokens': 200}),
                ('bad', {'completion_tokens': 2}), TimeoutError('no usage')]):
                async def call(parse=str):
                    return await ledger.call(provider, [], temperature=0, max_tokens=200, retries=0, parse=parse)
                self.assertEqual((await call())[3], .01)
                self.assertEqual((await call())[3], .2)
                with self.assertRaises(ValueError):
                    await call(int)
                self.assertEqual(ledger.spent, .212)
                with self.assertRaises(TimeoutError):
                    await call()
                self.assertEqual(ledger.spent, .412)
            ledger.db.close()

    def test_no_group_shared_and_minor_sources_included(self):
        def row(id, source, key):
            return {'id': id, 'source': source, 'metadata': key, 'messages': [{}, {'content': id}]}
        commits = [row(f'{sha}-{n}', 'git_commit', {'commit': str(sha)}) for sha in range(1, 11) for n in range(2)]
        docs = [row('guide-one', 'docs', {'path': 'docs/guide.md'}), row('guide-two', 'docs', {'path': 'docs/guide.md'})]
        result = extract_dataset.sample_dataset([commits, docs], 10, 2)
        groups = {split: {(r['metadata'].get('commit') or r['metadata'].get('path')) for r in result if r['split'] == split} for split in ['train', 'holdout']}
        self.assertEqual(len(result), 10)
        self.assertIn('docs', {r['source'] for r in result})
        self.assertEqual(sum(r['split'] == 'holdout' for r in result), 2)
        self.assertFalse(groups['train'] & groups['holdout'])
