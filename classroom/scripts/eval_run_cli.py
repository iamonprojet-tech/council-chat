#!/usr/bin/env python3
"""Run the PR-CLASS-0 comparative eval with local CLIs and vLLM.

The runner is deliberately resumable. It writes generations and judge rankings
incrementally so a CLI timeout or pod restart does not invalidate previous work.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

from common import ROOT, append_jsonl, log_event, read_jsonl, write_jsonl


SETUPS = {
    "qwen-base": "qwen3.6-27b-base",
    "qwen-sft": "boby-code-sft",
    "qwen-sft-dpo": "boby-code",
}
ALL_SETUPS = ["qwen-base", "qwen-sft", "qwen-sft-dpo", "claude-opus-4.7"]
JUDGES = ["claude", "codex", "gemini"]


def run_cmd(cmd: list[str], *, timeout: int, cwd: Path = ROOT) -> str:
    started = time.monotonic()
    res = subprocess.run(  # noqa: S603 - fixed commands from this script.
        cmd,
        cwd=cwd,
        check=False,
        text=True,
        capture_output=True,
        timeout=timeout,
        env={**os.environ, "NO_COLOR": "1", "TERM": "dumb"},
    )
    if res.returncode != 0:
        detail = (res.stderr or res.stdout).strip()[-2000:]
        raise RuntimeError(f"{cmd[0]} failed after {time.monotonic() - started:.1f}s: {detail}")
    return res.stdout.strip()


def retry_call(label: str, fn, *, attempts: int = 3, base_delay: float = 5.0):
    last_error: Exception | None = None
    for attempt in range(1, attempts + 1):
        try:
            return fn()
        except Exception as exc:  # noqa: BLE001 - resumable long-running eval runner.
            last_error = exc
            if attempt == attempts:
                break
            time.sleep(base_delay * attempt)
    raise RuntimeError(f"{label} failed after {attempts} attempts: {last_error}") from last_error


def extract_json(text: str) -> Any:
    fenced = re.search(r"```(?:json)?\s*(.*?)```", text, re.S | re.I)
    candidate = fenced.group(1) if fenced else text
    start = min([i for i in (candidate.find("{"), candidate.find("[")) if i >= 0], default=-1)
    if start < 0:
        raise ValueError(f"no JSON in output: {text[:500]}")
    end_obj = candidate.rfind("}")
    end_arr = candidate.rfind("]")
    end = max(end_obj, end_arr)
    if end < start:
        raise ValueError(f"truncated JSON in output: {text[:500]}")
    return json.loads(candidate[start : end + 1])


def chat_vllm(vllm_url: str, model: str, messages: list[dict[str, str]], max_tokens: int) -> str:
    clean_messages = [dict(m) for m in messages[:2]]
    if clean_messages and clean_messages[0].get("role") == "system":
        clean_messages[0]["content"] = (
            clean_messages[0]["content"].rstrip()
            + "\n\nDo not reveal chain-of-thought, hidden reasoning, or a thinking process. "
            "Return only the final answer a senior boby-code agent should give. "
            "Be concrete and repo-specific: include actionable decisions, risks, and "
            "verification commands when they are relevant. Avoid generic summaries."
        )
    payload = {
        "model": model,
        "messages": clean_messages,
        "temperature": 0.2,
        "max_tokens": max_tokens,
        "stream": False,
        "chat_template_kwargs": {"enable_thinking": False},
    }
    req = urllib.request.Request(
        vllm_url.rstrip("/") + "/v1/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={"content-type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=240) as res:
            data = json.loads(res.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", "replace")[:1000]
        raise RuntimeError(f"vLLM HTTP {err.code}: {detail}") from err
    return str(data["choices"][0]["message"]["content"])


def claude_answer(messages: list[dict[str, str]], max_tokens: int) -> str:
    prompt = (
        f"System:\n{messages[0]['content']}\n\n"
        f"User:\n{messages[1]['content']}\n\n"
        f"Answer as boby-code. Keep the answer under {max_tokens} tokens."
    )
    return run_cmd(
        [
            "claude",
            "-p",
            "--model",
            "opus",
            "--permission-mode",
            "bypassPermissions",
            "--output-format",
            "text",
            prompt,
        ],
        timeout=300,
    )


def codex_json(prompt: str) -> Any:
    with tempfile.NamedTemporaryFile("w+", suffix=".json", delete=False) as tmp:
        out_path = Path(tmp.name)
    try:
        run_cmd(
            [
                "codex",
                "exec",
                "--dangerously-bypass-approvals-and-sandbox",
                "-C",
                str(ROOT),
                "--output-last-message",
                str(out_path),
                prompt,
            ],
            timeout=240,
        )
        return extract_json(out_path.read_text(encoding="utf-8", errors="ignore"))
    finally:
        out_path.unlink(missing_ok=True)


def judge_json(judge: str, prompt: str) -> Any:
    if judge == "claude":
        return extract_json(
            run_cmd(
                [
                    "claude",
                    "-p",
                    "--model",
                    "opus",
                    "--permission-mode",
                    "bypassPermissions",
                    "--output-format",
                    "text",
                    prompt,
                ],
                timeout=240,
            )
        )
    if judge == "codex":
        return codex_json(prompt)
    if judge == "gemini":
        return extract_json(
            run_cmd(
                ["gemini", "-p", prompt, "--yolo", "--skip-trust", "-o", "text"],
                timeout=240,
            )
        )
    raise ValueError(judge)


def generation_done(rows: list[dict[str, Any]]) -> set[tuple[str, str]]:
    return {(str(r["case_id"]), str(r["setup"])) for r in rows}


def load_generation_map(rows: list[dict[str, Any]]) -> dict[str, dict[str, str]]:
    out: dict[str, dict[str, str]] = {}
    for row in rows:
        out.setdefault(str(row["case_id"]), {})[str(row["setup"])] = str(row["answer"])
    return out


def generate(args: argparse.Namespace, cases: list[dict[str, Any]]) -> None:
    out = Path(args.generations)
    rows = read_jsonl(out)
    done = generation_done(rows)
    selected = set(args.generate_setups.split(",")) if args.generate_setups else set(ALL_SETUPS)
    qwen_tasks: list[tuple[dict[str, Any], str, str]] = []
    for case in cases:
        case_id = str(case["id"])
        for setup, model in SETUPS.items():
            if setup not in selected:
                continue
            if (case_id, setup) in done:
                continue
            qwen_tasks.append((case, setup, model))

    def run_qwen(task: tuple[dict[str, Any], str, str]) -> tuple[dict[str, Any], str, str, str, int]:
        case, setup, model = task
        started = time.monotonic()
        answer = retry_call(
            f"vllm:{setup}:{case['id']}",
            lambda: chat_vllm(args.vllm_url, model, case["messages"], args.max_tokens),
        )
        return case, setup, model, answer, int((time.monotonic() - started) * 1000)

    if qwen_tasks:
        with ThreadPoolExecutor(max_workers=max(1, args.generation_concurrency)) as pool:
            futures = [pool.submit(run_qwen, task) for task in qwen_tasks]
            for future in as_completed(futures):
                try:
                    case, setup, model, answer, latency_ms = future.result()
                except Exception as exc:  # noqa: BLE001 - preserve completed rows and allow rerun.
                    log_event("phase8_eval", "generation_error", error=str(exc), cash_cost_usd=0.0)
                    continue
                case_id = str(case["id"])
                if (case_id, setup) in generation_done(read_jsonl(out)):
                    continue
                append_jsonl(
                    out,
                    {
                        "case_id": case_id,
                        "setup": setup,
                        "model": model,
                        "answer": answer,
                        "latency_ms": latency_ms,
                    },
                )
                log_event("phase8_eval", "generation", case_id=case_id, setup=setup, cash_cost_usd=0.0)

    rows = read_jsonl(out)
    done = generation_done(rows)
    claude_tasks: list[dict[str, Any]] = []
    for case in cases:
        case_id = str(case["id"])
        if "claude-opus-4.7" not in selected or (case_id, "claude-opus-4.7") in done:
            continue
        claude_tasks.append(case)

    def run_claude(case: dict[str, Any]) -> tuple[dict[str, Any], str, int]:
        started = time.monotonic()
        answer = retry_call(
            f"claude:{case['id']}",
            lambda: claude_answer(case["messages"], args.max_tokens),
        )
        return case, answer, int((time.monotonic() - started) * 1000)

    if claude_tasks:
        with ThreadPoolExecutor(max_workers=max(1, args.generation_concurrency)) as pool:
            futures = [pool.submit(run_claude, case) for case in claude_tasks]
            for future in as_completed(futures):
                try:
                    case, answer, latency_ms = future.result()
                except Exception as exc:  # noqa: BLE001 - preserve completed rows and allow rerun.
                    log_event("phase8_eval", "generation_error", setup="claude-opus-4.7", error=str(exc), cash_cost_usd=0.0)
                    continue
                case_id = str(case["id"])
                if (case_id, "claude-opus-4.7") in generation_done(read_jsonl(out)):
                    continue
                append_jsonl(
                    out,
                    {
                        "case_id": case_id,
                        "setup": "claude-opus-4.7",
                        "model": "claude-opus-cli",
                        "answer": answer,
                        "latency_ms": latency_ms,
                    },
                )
                log_event("phase8_eval", "generation", case_id=case_id, setup="claude-opus-4.7", cash_cost_usd=0.0)


def judge_prompt(case: dict[str, Any], outputs: dict[str, str]) -> str:
    ref = case["messages"][2]["content"] if len(case["messages"]) > 2 else ""
    payload = {
        "case_id": case["id"],
        "system": case["messages"][0]["content"],
        "user": case["messages"][1]["content"],
        "reference_answer": ref,
        "candidate_answers": {setup: outputs.get(setup, "") for setup in ALL_SETUPS},
    }
    return (
        "You are a strict senior code judge for boby-code. Grade each candidate "
        "answer on correctness, completeness, repo-fit, safety, and concise style. "
        "Use the reference answer only as context; do not reward copying if it misses "
        "the user request. For beats_claude, true means the candidate is at least as "
        "good as claude-opus-4.7 for this case.\n\n"
        "Return JSON only, exactly this shape:\n"
        '{"qwen-base":{"rating":1,"beats_claude":false},'
        '"qwen-sft":{"rating":1,"beats_claude":false},'
        '"qwen-sft-dpo":{"rating":1,"beats_claude":false},'
        '"claude-opus-4.7":{"rating":1,"beats_claude":true}}\n\n'
        f"Evaluation payload:\n{json.dumps(payload, ensure_ascii=False)}"
    )


def judge(args: argparse.Namespace, cases: list[dict[str, Any]]) -> None:
    generations = load_generation_map(read_jsonl(Path(args.generations)))
    rankings_path = Path(args.rankings)
    existing = read_jsonl(rankings_path)
    done = {(str(r["case_id"]), str(r["judge"]), str(r["setup"])) for r in existing}
    tasks: list[tuple[dict[str, Any], str, str]] = []
    for case in cases:
        case_id = str(case["id"])
        outputs = generations.get(case_id, {})
        if any(setup not in outputs for setup in ALL_SETUPS):
            continue
        prompt = judge_prompt(case, outputs)
        pending = [
            judge_name
            for judge_name in JUDGES
            if not all((case_id, judge_name, setup) in done for setup in ALL_SETUPS)
        ]
        if not pending:
            continue
        for judge_name in pending:
            tasks.append((case, prompt, judge_name))

    def run_one(task: tuple[dict[str, Any], str, str]) -> tuple[str, str, float, Any]:
        case, prompt, judge_name = task
        started = time.monotonic()
        data = retry_call(f"judge:{judge_name}:{case['id']}", lambda: judge_json(judge_name, prompt))
        return str(case["id"]), judge_name, started, data

    if not tasks:
        return

    with ThreadPoolExecutor(max_workers=max(1, args.judge_concurrency)) as pool:
        futures = [pool.submit(run_one, task) for task in tasks]
        for future in as_completed(futures):
            try:
                case_id, judge_name, started, data = future.result()
                for setup in ALL_SETUPS:
                    item = data[setup]
                    append_jsonl(
                        rankings_path,
                        {
                            "case_id": case_id,
                            "judge": judge_name,
                            "setup": setup,
                            "rating": int(item["rating"]),
                            "beats_claude": bool(item.get("beats_claude", setup == "claude-opus-4.7")),
                            "latency_ms": int((time.monotonic() - started) * 1000),
                            "cash_cost_usd": 0.0,
                        },
                    )
                log_event("phase8_eval", "judgment", case_id=case_id, judge=judge_name, cash_cost_usd=0.0)
            except Exception as exc:  # noqa: BLE001 - preserve completed rows and allow rerun.
                log_event("phase8_eval", "judgment_error", error=str(exc), cash_cost_usd=0.0)


def write_report(rankings: Path, out: Path) -> None:
    rows = read_jsonl(rankings)
    by_setup: dict[str, list[dict[str, Any]]] = {setup: [] for setup in ALL_SETUPS}
    for row in rows:
        by_setup.setdefault(str(row["setup"]), []).append(row)
    lines = [
        "# Eval v1 boby-code",
        "",
        "| setup | judge rows | cases covered | avg rating | >=9/10 rate | win rate vs Claude |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    summary: dict[str, Any] = {}
    for setup in ALL_SETUPS:
        items = by_setup.get(setup, [])
        case_count = len({str(i["case_id"]) for i in items})
        ratings = [float(i["rating"]) for i in items]
        wins = [bool(i["beats_claude"]) for i in items if setup != "claude-opus-4.7"]
        avg = sum(ratings) / len(ratings) if ratings else 0.0
        high = sum(1 for r in ratings if r >= 9) / len(ratings) if ratings else 0.0
        win_rate = sum(1 for w in wins if w) / len(wins) if wins else 1.0
        summary[setup] = {
            "judge_rows": len(items),
            "cases_covered": case_count,
            "avg_rating": round(avg, 4),
            "high_rate": round(high, 4),
            "win_rate_vs_claude": round(win_rate, 4),
        }
        lines.append(f"| {setup} | {len(items)} | {case_count} | {avg:.2f} | {high:.1%} | {win_rate:.1%} |")
    lines.extend(["", "```json", json.dumps(summary, indent=2), "```", ""])
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(lines), encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--holdout", default=str(ROOT / "classroom" / "datasets" / "raw" / "holdout_v1.jsonl"))
    parser.add_argument("--generations", default=str(ROOT / "classroom" / "datasets" / "raw" / "eval_generations.jsonl"))
    parser.add_argument("--rankings", default=str(ROOT / "classroom" / "datasets" / "raw" / "eval_rankings.jsonl"))
    parser.add_argument("--report", default=str(ROOT / "classroom" / "reports" / "eval_v1.md"))
    parser.add_argument("--vllm-url", default=os.environ.get("BOBY_LOCAL_VLLM_URL", "http://127.0.0.1:8000"))
    parser.add_argument("--limit", type=int, default=100)
    parser.add_argument("--max-tokens", type=int, default=1024)
    parser.add_argument("--judge-concurrency", type=int, default=3)
    parser.add_argument("--generation-concurrency", type=int, default=4)
    parser.add_argument(
        "--generate-setups",
        default="",
        help="Comma-separated subset to generate. Defaults to all setups.",
    )
    parser.add_argument("--skip-generate", action="store_true")
    parser.add_argument("--skip-judge", action="store_true")
    args = parser.parse_args()

    cases = read_jsonl(Path(args.holdout))[: args.limit]
    log_event("phase8_eval", "start", cases=len(cases), cash_cost_usd=0.0)
    if not args.skip_generate:
        generate(args, cases)
    if not args.skip_judge:
        judge(args, cases)
    write_report(Path(args.rankings), Path(args.report))
    log_event("phase8_eval", "complete", cases=len(cases), cash_cost_usd=0.0)
    print(args.report)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
