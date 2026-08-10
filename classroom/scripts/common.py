#!/usr/bin/env python3
"""Shared helpers for the boby classroom pipeline.

The scripts intentionally depend only on the Python standard library. API
providers are configured as OpenAI-compatible chat completion endpoints so the
same runner can target direct vendors or a gateway such as OpenRouter.
"""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[2]

# Répertoire d'ÉTAT de la classroom (sorties de run, journaux).
#
# Pourquoi pas `classroom/reports/` : boby.service tourne sous
# `ProtectHome=read-only` et n'ouvre en écriture que les chemins de
# `ReadWritePaths` — sous le repo, uniquement `data/` et `.git/`. Écrire dans
# `classroom/` levait donc `OSError: [Errno 30] Read-only file system` dès le
# premier `log_event`, ce qui faisait échouer l'Atelier instantanément avec un
# traceback brut (audit ticket unique 2026-08-10, P0 #5).
#
# Bénéfice secondaire : `data/` est gitignoré. L'ancien chemin écrivait dans un
# fichier SUIVI par git, ce qui salissait le repo à chaque run — et un repo sale
# fait ensuite refuser le clone du Moteur (P0 #7). Même cause, deux symptômes.
STATE_DIR = Path(os.environ.get("BOBY_CLASSROOM_STATE_DIR") or (ROOT / "data" / "classroom"))
RUN_LOG = STATE_DIR / "reports" / "run_log.jsonl"


def load_dotenv(path: Path | None = None) -> None:
    env_path = path or ROOT / ".env"
    if not env_path.exists():
        return
    for line in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, value = stripped.split("=", 1)
        key = key.strip()
        if not key or key in os.environ:
            continue
        value = value.strip().strip('"').strip("'")
        os.environ[key] = value


load_dotenv()


def stable_id(*parts: str, prefix: str = "cls") -> str:
    digest = sha256("\n".join(parts).encode("utf-8", "replace")).hexdigest()[:16]
    return f"{prefix}_{digest}"


def read_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    rows: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


class ClassroomWriteError(RuntimeError):
    """Écriture impossible — message lisible plutôt qu'un traceback brut.

    Remonte la CAUSE (dossier en lecture seule, permission refusée) et le
    chemin visé, pour que l'UI de l'Atelier affiche autre chose qu'une pile
    d'appels (audit ticket unique 2026-08-10, P0 #5).
    """


def _writable_or_raise(path: Path) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
    except OSError as err:
        raise ClassroomWriteError(
            f"Impossible de créer le dossier {path.parent} ({err.strerror}). "
            f"L'Atelier n'écrit que sous un chemin autorisé en écriture — "
            f"définis BOBY_CLASSROOM_STATE_DIR sur un dossier accessible."
        ) from err


def append_jsonl(path: Path, row: dict[str, Any]) -> None:
    _writable_or_raise(path)
    try:
        with path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")
    except OSError as err:
        raise ClassroomWriteError(
            f"Écriture refusée sur {path} ({err.strerror}). "
            f"Définis BOBY_CLASSROOM_STATE_DIR sur un dossier accessible en écriture."
        ) from err


def write_jsonl(path: Path, rows: list[dict[str, Any]]) -> None:
    _writable_or_raise(path)
    try:
        with path.open("w", encoding="utf-8") as f:
            for row in rows:
                f.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")
    except OSError as err:
        raise ClassroomWriteError(
            f"Écriture refusée sur {path} ({err.strerror}). "
            f"Définis BOBY_CLASSROOM_STATE_DIR sur un dossier accessible en écriture."
        ) from err


def log_event(phase: str, event: str, **fields: Any) -> None:
    append_jsonl(
        RUN_LOG,
        {
            "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "phase": phase,
            "event": event,
            **fields,
        },
    )


def estimate_tokens(text: str) -> int:
    # Conservative enough for budget gating before the vendor returns usage.
    return max(1, (len(text) + 3) // 4)


def estimate_cost_usd(
    input_text: str,
    output_text: str,
    input_per_mtok: float,
    output_per_mtok: float,
) -> float:
    input_cost = estimate_tokens(input_text) / 1_000_000 * input_per_mtok
    output_cost = estimate_tokens(output_text) / 1_000_000 * output_per_mtok
    return input_cost + output_cost


@dataclass(frozen=True)
class Provider:
    name: str
    model: str
    base_url: str
    api_key_env: str
    input_per_mtok: float
    output_per_mtok: float
    enabled: bool = True
    rate_limit_rps: float = 2.0
    timeout_seconds: int = 120

    @property
    def api_key(self) -> str | None:
        return os.environ.get(self.api_key_env)

    @property
    def chat_url(self) -> str:
        return self.base_url.rstrip("/") + "/chat/completions"


def load_provider_config(path: Path, group: str) -> tuple[float, list[Provider]]:
    cfg = json.loads(path.read_text(encoding="utf-8"))
    section = cfg[group]
    budget = float(section["budget_usd"])
    providers = [
        Provider(
            name=str(item["name"]),
            model=str(item["model"]),
            base_url=str(item["base_url"]),
            api_key_env=str(item["api_key_env"]),
            input_per_mtok=float(item.get("input_per_mtok", 0)),
            output_per_mtok=float(item.get("output_per_mtok", 0)),
            enabled=bool(item.get("enabled", True)),
            rate_limit_rps=float(item.get("rate_limit_rps", 2)),
            timeout_seconds=int(item.get("timeout_seconds", 120)),
        )
        for item in section["providers"]
    ]
    return budget, providers


def chat_completion(
    provider: Provider,
    messages: list[dict[str, str]],
    *,
    temperature: float = 0.2,
    max_tokens: int = 2048,
) -> tuple[str, dict[str, Any]]:
    key = provider.api_key
    if not key:
        raise RuntimeError(f"{provider.api_key_env} missing")
    payload = {
        "model": provider.model,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "stream": False,
    }
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        provider.chat_url,
        data=body,
        headers={
            "authorization": f"Bearer {key}",
            "content-type": "application/json",
        },
        method="POST",
    )
    try:
        # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected -- provider.chat_url provient de la config LLM interne (endpoints connus), pas d'un input utilisateur → pas de SSRF.
        with urllib.request.urlopen(req, timeout=provider.timeout_seconds) as res:
            raw = res.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", "replace")[:1000]
        raise RuntimeError(f"HTTP {err.code}: {detail}") from err
    data = json.loads(raw)
    try:
        content = data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as err:
        raise RuntimeError(f"unexpected chat completion response: {raw[:1000]}") from err
    usage = data.get("usage", {})
    return str(content), usage if isinstance(usage, dict) else {}
