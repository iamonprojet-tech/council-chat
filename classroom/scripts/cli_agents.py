#!/usr/bin/env python3
"""CLI agent helpers for PR-CLASS-0.

These adapters use the already-authenticated boby CLIs on the VPS. They avoid
API keys and keep each call non-interactive.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import subprocess
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from common import estimate_cost_usd, estimate_tokens


@dataclass(frozen=True)
class CliProfile:
    name: str
    kind: str
    role_prompt: str
    input_per_mtok: float = 0.0
    output_per_mtok: float = 0.0
    timeout_seconds: int = 240


TEACHER_PROFILES = [
    CliProfile(
        name="claude_architect",
        kind="claude",
        role_prompt="Tu es le professeur architecte: priorise architecture, risques P1/P2, tests et integration boby.",
    ),
    CliProfile(
        name="codex_implementer",
        kind="codex",
        role_prompt="Tu es le professeur implementer: donne une solution executable, concise, proche du repo, avec commandes de verification.",
    ),
    CliProfile(
        name="gemini_reviewer",
        kind="gemini",
        role_prompt="Tu es le professeur reviewer: challenge les hypotheses, trouve les oublis, propose une reponse robuste.",
        timeout_seconds=360,
    ),
    CliProfile(
        name="kimi_product",
        kind="kimi",
        role_prompt="Tu es le professeur product-engineer: optimise pour le MVP boby et la livraison utile, sans sur-ingenierie.",
    ),
    CliProfile(
        name="codex_auditor",
        kind="codex",
        role_prompt="Tu es le professeur auditor: reponds comme un audit senior, findings d'abord, patch/test ensuite.",
    ),
]


SYNTHESIS_PROFILE = CliProfile(
    name="multi_teacher_synthesizer",
    kind="claude",
    role_prompt=(
        "Tu es le synthétiseur multi-teacher boby-code. "
        "Fusionne les meilleures idees des profs en une seule reponse SFT canonique, "
        "directe, testable, sans fausse execution."
    ),
    timeout_seconds=300,
)


JUDGE_PROFILES = [
    CliProfile(
        name="claude_quality_judge",
        kind="claude",
        role_prompt="Tu es un juge qualite strict. Note correctness, completude et utilite SFT pour boby-code.",
    ),
    CliProfile(
        name="gemini_judge",
        kind="gemini",
        role_prompt="Tu es un juge Gemini strict. Challenge la reponse et retourne uniquement le JSON demande.",
    ),
    CliProfile(
        name="claude_safety_style_judge",
        kind="claude",
        role_prompt="Tu es un juge securite/style strict. Note securite, sobriete, absence d'hallucination et alignement boby.",
    ),
]


def apply_role(profile: CliProfile, prompt: str) -> str:
    return f"{profile.role_prompt}\n\n{prompt}".strip()


async def run_profile(profile: CliProfile, prompt: str, *, cwd: Path, max_output_chars: int = 24000) -> dict[str, Any]:
    started = time.monotonic()
    effective = apply_role(profile, prompt)
    if profile.kind == "claude":
        text, meta = await _run_claude(effective, cwd=cwd, timeout=profile.timeout_seconds)
    elif profile.kind == "codex":
        text, meta = await _run_codex(effective, cwd=cwd, timeout=profile.timeout_seconds)
    elif profile.kind == "gemini":
        text, meta = await _run_gemini(effective, cwd=cwd, timeout=profile.timeout_seconds)
    elif profile.kind == "kimi":
        text, meta = await _run_kimi(effective, timeout=profile.timeout_seconds)
    else:
        raise ValueError(f"unknown CLI kind: {profile.kind}")
    if len(text) > max_output_chars:
        text = text[:max_output_chars] + "\n...[truncated]\n"
    elapsed_ms = int((time.monotonic() - started) * 1000)
    # Subscription CLIs have no incremental cash cost for this pipeline.
    # Some CLIs expose an internal/model cost; keep it for observability but
    # do not count it against PR-CLASS-0 cash budget.
    internal_cost = meta.pop("cost_usd", None)
    if internal_cost is None:
        internal_cost = estimate_cost_usd(effective, text, profile.input_per_mtok, profile.output_per_mtok)
        meta["internal_cost_estimated"] = True
    else:
        meta["internal_cost_estimated"] = False
    meta["internal_cost_usd"] = round(float(internal_cost), 6)
    meta["cost_usd"] = 0.0
    meta["latency_ms"] = elapsed_ms
    meta["input_tokens_est"] = estimate_tokens(effective)
    meta["output_tokens_est"] = estimate_tokens(text)
    return {"text": text, "meta": meta}


async def _run_subprocess(
    cmd: list[str],
    *,
    input_text: str | None = None,
    cwd: Path | None = None,
    timeout: int,
    env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    def run() -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            cmd,
            input=input_text,
            cwd=str(cwd) if cwd else None,
            env=env,
            text=True,
            capture_output=True,
            timeout=timeout,
        )

    return await asyncio.to_thread(run)


async def _run_claude(prompt: str, *, cwd: Path, timeout: int) -> tuple[str, dict[str, Any]]:
    r = await _run_subprocess(
        [os.environ.get("CLAUDE_CLI", "claude"), "-p", "--output-format", "json", "--no-session-persistence", "--disable-slash-commands", "--permission-mode", "dontAsk"],
        input_text=prompt,
        cwd=cwd,
        timeout=timeout,
    )
    if r.returncode != 0:
        raise RuntimeError(f"claude exit {r.returncode}: {r.stderr[-1000:]}")
    meta: dict[str, Any] = {"stderr": r.stderr[-1000:] if r.stderr else ""}
    try:
        parsed = json.loads(r.stdout)
        text = str(parsed.get("result") or "")
        meta["raw_usage"] = parsed.get("usage")
        meta["modelUsage"] = parsed.get("modelUsage")
        if isinstance(parsed.get("total_cost_usd"), (int, float)):
            meta["cost_usd"] = float(parsed["total_cost_usd"])
        elif isinstance(parsed.get("modelUsage"), dict):
            meta["cost_usd"] = sum(
                float(v.get("costUSD", 0))
                for v in parsed["modelUsage"].values()
                if isinstance(v, dict)
            )
    except json.JSONDecodeError:
        text = r.stdout.strip()
    return text.strip(), meta


async def _run_codex(prompt: str, *, cwd: Path, timeout: int) -> tuple[str, dict[str, Any]]:
    with tempfile.TemporaryDirectory(prefix="boby-codex-") as tmp:
        tmp_path = Path(tmp)
        r = await _run_subprocess(
            [
                os.environ.get("CODEX_CLI", "codex"),
                "exec",
                "--sandbox", "read-only",
                "--skip-git-repo-check",
                "--ephemeral",
                "--ignore-rules",
                "-C", str(tmp_path),
                "--color", "never",
                "--json",
                "-",
            ],
            input_text=prompt,
            cwd=tmp_path,
            timeout=timeout,
        )
    if r.returncode != 0 and not r.stdout.strip():
        raise RuntimeError(f"codex exit {r.returncode}: {r.stderr[-1000:]}")
    answer = ""
    usage: dict[str, Any] = {}
    for line in r.stdout.splitlines():
        t = line.strip()
        if not t.startswith("{"):
            continue
        try:
            ev = json.loads(t)
        except json.JSONDecodeError:
            continue
        item = ev.get("item")
        if isinstance(item, dict) and item.get("type") == "agent_message" and isinstance(item.get("text"), str):
            answer = item["text"]
        if ev.get("type") == "turn.completed" and isinstance(ev.get("usage"), dict):
            usage = ev["usage"]
    return (answer or r.stdout.strip()).strip(), {"usage": usage, "stderr": r.stderr[-1000:] if r.stderr else ""}


async def _run_gemini(prompt: str, *, cwd: Path, timeout: int) -> tuple[str, dict[str, Any]]:
    r = await _run_subprocess(
        [os.environ.get("GEMINI_CLI", "gemini"), "--skip-trust", "-p", prompt],
        cwd=cwd,
        timeout=timeout,
    )
    if r.returncode != 0:
        raise RuntimeError(f"gemini exit {r.returncode}: {r.stderr[-1000:]}")
    return r.stdout.strip(), {"stderr": r.stderr[-1000:] if r.stderr else ""}


async def _run_kimi(prompt: str, *, timeout: int) -> tuple[str, dict[str, Any]]:
    with tempfile.TemporaryDirectory(prefix="boby-kimi-") as tmp:
        r = await _run_subprocess(
            [
                os.environ.get("KIMI_CLI", "kimi"),
                "--quiet",
                "--afk",
                "--no-thinking",
                "--prompt", prompt,
                "--work-dir", tmp,
            ],
            timeout=timeout,
        )
    if "LLM not set" in r.stdout or "LLM not set" in r.stderr:
        raise RuntimeError("kimi CLI not configured")
    if r.returncode != 0 and not r.stdout.strip():
        raise RuntimeError(f"kimi exit {r.returncode}: {r.stderr[-1000:]}")
    answer = extract_kimi_answer(r.stdout)
    return answer.strip(), {"stderr": r.stderr[-1000:] if r.stderr else ""}


def extract_kimi_answer(stdout: str) -> str:
    text = ""
    plain: list[str] = []
    for line in stdout.splitlines():
        t = line.strip()
        if not t or t.startswith("To resume this session:"):
            continue
        if t.startswith("{"):
            try:
                ev = json.loads(t)
            except json.JSONDecodeError:
                continue
            content = ev.get("content")
            if isinstance(content, list):
                blocks = [
                    str(b.get("text"))
                    for b in content
                    if isinstance(b, dict) and b.get("type") == "text" and isinstance(b.get("text"), str)
                ]
                if blocks:
                    text = "\n".join(blocks)
            elif isinstance(content, str):
                text = content
            elif isinstance(ev.get("text"), str):
                text = ev["text"]
        elif not re.match(r"^Turn(Begin|End)\(", t):
            plain.append(t)
    return text or "\n".join(plain)
