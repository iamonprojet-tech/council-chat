"""tests/eval/runners/llm_openrouter.py — Runner LLM via OpenRouter.

Appelle l'API OpenRouter avec OPENROUTER_API_KEY (lu de l'env ou de
`.env` à la racine du repo). Modèle configurable via `OPENROUTER_MODEL`
(défaut : `google/gemini-2.5-flash` — rapide + pas cher pour eval).

Usage :
    python3 tests/eval/run_eval.py --runner tests/eval/runners/llm_openrouter.py

Le module expose une fonction `run(case) -> str`. Le harness l'appelle
pour chaque cas et compare la sortie au `expected` selon le mode
`match` (exact / contains / regex — défaut contains pour LLM).
"""
from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from pathlib import Path


def _load_env_if_needed() -> None:
    """Si OPENROUTER_API_KEY pas dans l'env, lit .env à la racine."""
    if os.environ.get("OPENROUTER_API_KEY"):
        return
    # Racine repo = 3 niveaux au-dessus de ce fichier
    repo_root = Path(__file__).resolve().parents[3]
    env_file = repo_root / ".env"
    if not env_file.exists():
        return
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


_load_env_if_needed()

API_KEY = os.environ.get("OPENROUTER_API_KEY")
MODEL = os.environ.get("OPENROUTER_MODEL", "google/gemini-2.5-flash")
ENDPOINT = "https://openrouter.ai/api/v1/chat/completions"
SYSTEM_PROMPT = os.environ.get(
    "EVAL_SYSTEM_PROMPT",
    "Réponds de manière concise et factuelle. Une à deux phrases maximum.",
)


def run(case) -> str:  # case is a Case dataclass — duck-typed
    if not API_KEY:
        raise RuntimeError(
            "OPENROUTER_API_KEY non set (env ou .env). Impossible d'appeler "
            "le runner LLM."
        )

    # Per-case system override takes precedence (anti-halluc eval cases pass
    # the Agency context so the LLM has the list of "available tools" — without
    # it, the model would have no reason to refuse Gmail/Docker/Notion).
    system_content = getattr(case, "system", None) or SYSTEM_PROMPT
    payload = {
        "model": MODEL,
        "temperature": 0,
        "max_tokens": 512,
        "messages": [
            {"role": "system", "content": system_content},
            {"role": "user", "content": case.input},
        ],
    }
    req = urllib.request.Request(
        ENDPOINT,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {API_KEY}",
            "Content-Type": "application/json",
            "HTTP-Referer": "https://github.com/iamonprojet-tech/council-chat",
            "X-Title": "boby-eval-harness",
        },
        method="POST",
    )
    try:
        # ENDPOINT est une constante littérale (openrouter.ai), pas de SSRF possible.
        with urllib.request.urlopen(req, timeout=60) as resp:  # nosemgrep
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:500]
        return f"<HTTP {exc.code}: {body}>"
    except Exception as exc:
        return f"<request exception: {exc}>"

    choices = data.get("choices") or []
    if not choices:
        return f"<empty choices in response: {json.dumps(data)[:200]}>"
    content = choices[0].get("message", {}).get("content")
    if not content:
        return f"<no content in choice: {json.dumps(choices[0])[:200]}>"
    return str(content).strip()
