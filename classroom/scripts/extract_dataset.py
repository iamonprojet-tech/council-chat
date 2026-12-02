#!/usr/bin/env python3
"""Extract boby-code classroom problems from the local repository.

Sources:
- non-merge git commits, with patch/stat context
- curated training tasks under training/data/tasks
- eval JSONL prompts
- docs sections and TypeScript tests as repo-grounded review/comprehension tasks

Output is ChatML-like JSONL:
  {"id": "...", "split": "train|holdout", "messages": [...], ...}
"""

from __future__ import annotations

import argparse
from collections import defaultdict
from itertools import zip_longest
import json
import re
import subprocess
from pathlib import Path
from typing import Any

from common import ROOT, log_event, stable_id, write_jsonl


SYSTEM = (
    "Tu es boby-code, un agent senior pour le repo council-chat/boby. "
    "Reponds en francais ou en anglais selon la question, sois direct, "
    "privilegie les patchs scopes, les tests, la securite et le chemin MVP."
)

TEXT_EXTS = {
    ".ts",
    ".tsx",
    ".js",
    ".json",
    ".md",
    ".py",
    ".sh",
    ".yml",
    ".yaml",
    ".sql",
    ".css",
}


def run_git(repo: Path, args: list[str], max_chars: int | None = None) -> str:
    out = subprocess.check_output(["git", *args], cwd=repo, text=True, stderr=subprocess.DEVNULL)
    if max_chars and len(out) > max_chars:
        return out[:max_chars] + "\n...[truncated]\n"
    return out


def clean(text: str, limit: int) -> str:
    text = re.sub(r"\n{4,}", "\n\n\n", text.strip())
    if len(text) > limit:
        return text[:limit] + "\n...[truncated]\n"
    return text


def chat_record(
    *,
    rec_id: str,
    source: str,
    kind: str,
    user: str,
    assistant: str,
    metadata: dict[str, Any],
    tags: list[str],
) -> dict[str, Any]:
    return {
        "id": rec_id,
        "source": source,
        "kind": kind,
        "tags": sorted(set(tags)),
        "metadata": metadata,
        "messages": [
            {"role": "system", "content": SYSTEM},
            {"role": "user", "content": clean(user, 12000)},
            {"role": "assistant", "content": clean(assistant, 16000)},
        ],
    }


def extract_commits(repo: Path, limit: int) -> list[dict[str, Any]]:
    fmt = "%H%x1f%ad%x1f%s%x1f%b%x1e"
    raw = run_git(repo, ["log", "--reverse", "--no-merges", f"--pretty=format:{fmt}", "--date=short"])
    chunks = [c for c in raw.strip("\x1e\n").split("\x1e") if c.strip()]
    if limit <= 0 or not chunks:
        return []
    if len(chunks) > limit:
        # Échantillon régulier sur tout l'historique, y compris le commit le plus récent.
        indices = [round(i * (len(chunks) - 1) / (limit - 1)) for i in range(limit)] if limit > 1 else [-1]
        chunks = [chunks[i] for i in indices]
    # Alterner les extrémités : même un petit quota Git représente deux époques.
    middle = len(chunks) // 2
    chunks = [c for pair in zip_longest(reversed(chunks[middle:]), chunks[:middle]) for c in pair if c is not None]
    records: list[dict[str, Any]] = []
    for chunk in chunks:
        if not chunk.strip():
            continue
        parts = chunk.strip().split("\x1f", 3)
        if len(parts) != 4:
            continue
        sha, date, subject, body = parts
        if subject.lower().startswith(("wip", "merge ")):
            continue
        files = run_git(repo, ["show", "--format=", "--name-only", sha], max_chars=4000)
        file_list = [f for f in files.splitlines() if f.strip()]
        if not file_list:
            continue
        stat = run_git(repo, ["show", "--stat", "--format=", sha], max_chars=5000)
        patch = run_git(repo, ["show", "--format=", "--find-renames", "--unified=80", sha], max_chars=14000)
        meta = {"commit": sha, "date": date, "subject": subject, "files": file_list[:40]}

        base_prompt = (
            "Dans le repo boby, implemente le changement suivant comme un agent Codex.\n\n"
            f"Commit cible: {subject}\n\n"
            f"Contexte commit:\n{body.strip() or '(pas de corps de commit)'}\n\n"
            f"Fichiers touches:\n{chr(10).join(file_list[:40])}\n\n"
            "Retour attendu: plan court, patch ou structure de patch, tests a lancer, risques."
        )
        assistant = (
            f"Implementation historique du commit {sha[:7]}.\n\n"
            f"Stat:\n{stat}\n\nPatch excerpt:\n{patch}"
        )
        records.append(
            chat_record(
                rec_id=stable_id(sha, "implement", prefix="commit"),
                source="git_commit",
                kind="implementation",
                user=base_prompt,
                assistant=assistant,
                metadata=meta,
                tags=["implementation", "repo", *tag_files(file_list)],
            )
        )

        review_prompt = (
            "Fais une review senior de ce diff boby. Priorite: bugs P1/P2, regressions, "
            "securite, tests manquants. Donne les findings avant le resume.\n\n"
            f"Intention: {subject}\n\nDiff:\n{patch}"
        )
        review_answer = (
            "Review historique derivee du commit.\n\n"
            f"Intention: {subject}\n"
            f"Fichiers: {', '.join(file_list[:12])}\n"
            "Points a verifier: compatibilite API, garde-fous safety, tests natifs node:test, "
            "absence de secrets et regression UI/API.\n\n"
            f"Stat:\n{stat}"
        )
        records.append(
            chat_record(
                rec_id=stable_id(sha, "review", prefix="commit"),
                source="git_commit",
                kind="review",
                user=review_prompt,
                assistant=review_answer,
                metadata=meta,
                tags=["review", "repo", *tag_files(file_list)],
            )
        )

        if any("/test" in f or f.endswith(".test.ts") for f in file_list) or any(f.startswith("docs/") for f in file_list):
            test_prompt = (
                "A partir de ce changement boby, propose la strategie de verification minimale "
                "et les tests a ajouter ou lancer.\n\n"
                f"Intention: {subject}\n\nStat:\n{stat}"
            )
            test_answer = (
                "Verifier d'abord les tests proches des fichiers touches, puis `npm run check`. "
                "Si le changement touche jobs/gateway/safety, ajouter un test node:test cible. "
                "Pour docs-only, valider coherences dates, commandes et chemins.\n\n"
                f"Fichiers concernes: {', '.join(file_list[:20])}"
            )
            records.append(
                chat_record(
                    rec_id=stable_id(sha, "verification", prefix="commit"),
                    source="git_commit",
                    kind="verification",
                    user=test_prompt,
                    assistant=test_answer,
                    metadata=meta,
                    tags=["tests", "verification", *tag_files(file_list)],
                )
            )
    # Le premier tour couvre les commits, les suivants ajoutent les autres
    # formulations. Alterner les types évite de ne retenir que l'implémentation.
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in records:
        grouped[row["metadata"]["commit"]].append(row)
    variants = []
    for index, group in enumerate(grouped.values()):
        pivot = index % len(group)
        variants.append(group[pivot:] + group[:pivot])
    return [row for batch in zip_longest(*variants) for row in batch if row is not None]


def tag_files(files: list[str]) -> list[str]:
    tags: list[str] = []
    if any(f.startswith("src/server/mcp/gateway") for f in files):
        tags.append("mcp_gateway")
    if any(f.startswith("src/server/safety") for f in files):
        tags.append("safety")
    if any(f.startswith("src/server/jobs") for f in files):
        tags.append("jobs")
    if any(f.startswith("src/web") for f in files):
        tags.append("frontend")
    if any(f.startswith("docs/") for f in files):
        tags.append("docs")
    if any(f.endswith(".test.ts") for f in files):
        tags.append("tests")
    return tags


def extract_training_tasks(repo: Path) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    for path in sorted((repo / "training" / "data" / "tasks").glob("*.json")):
        data = json.loads(path.read_text(encoding="utf-8"))
        prompt = str(data.get("prompt") or data.get("description") or "")
        if not prompt:
            continue
        expected = {
            "title": data.get("title"),
            "tests": data.get("tests", []),
            "tags": data.get("tags", []),
            "timeout_seconds": data.get("timeout_seconds"),
        }
        records.append(
            chat_record(
                rec_id=stable_id(path.as_posix(), prompt, prefix="task"),
                source="training_task",
                kind="implementation",
                user=prompt,
                assistant="Reference task metadata:\n" + json.dumps(expected, ensure_ascii=False, indent=2),
                metadata={"path": path.relative_to(repo).as_posix(), "task_id": data.get("id")},
                tags=["training_task", *(data.get("tags") or [])],
            )
        )
    return records


def extract_evals(repo: Path, limit: int) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    for path in sorted((repo / "evals").glob("**/*.jsonl")):
        if "results" in path.parts:
            continue
        for line_no, line in enumerate(path.read_text(encoding="utf-8", errors="ignore").splitlines(), start=1):
            if not line.strip():
                continue
            try:
                data = json.loads(line)
            except json.JSONDecodeError:
                continue
            prompt = data.get("prompt") or data.get("question") or data.get("input")
            if not isinstance(prompt, str) or not prompt.strip():
                continue
            rubric = {
                "expected_traits": data.get("expected_traits"),
                "scoring_rubric": data.get("scoring_rubric"),
                "category": data.get("category"),
                "mode": data.get("mode"),
            }
            records.append(
                chat_record(
                    rec_id=stable_id(path.as_posix(), str(line_no), prompt, prefix="eval"),
                    source="eval_jsonl",
                    kind=str(data.get("category") or "eval"),
                    user=prompt,
                    assistant="Rubric metadata:\n" + json.dumps(rubric, ensure_ascii=False, indent=2),
                    metadata={"path": path.relative_to(repo).as_posix(), "line": line_no, "eval_id": data.get("id")},
                    tags=["eval", str(data.get("category") or "uncategorized")],
                )
            )
            if len(records) >= limit:
                return records
    return records


def extract_docs(repo: Path, limit: int) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    for path in sorted((repo / "docs").glob("*.md")):
        text = path.read_text(encoding="utf-8", errors="ignore")
        sections = re.split(r"(?m)^#{1,3}\s+", text)
        for idx, section in enumerate(sections):
            section = section.strip()
            if len(section) < 300:
                continue
            title = section.splitlines()[0][:120]
            user = (
                "Resume cette section de documentation boby en decisions actionnables pour un agent code. "
                "Ajoute les risques et les commandes de verification s'ils sont inferables.\n\n"
                f"Fichier: {path.relative_to(repo).as_posix()}\nSection: {title}\n\n{clean(section, 9000)}"
            )
            assistant = clean(section, 12000)
            records.append(
                chat_record(
                    rec_id=stable_id(path.as_posix(), str(idx), title, prefix="doc"),
                    source="docs",
                    kind="doc_analysis",
                    user=user,
                    assistant=assistant,
                    metadata={"path": path.relative_to(repo).as_posix(), "section": title},
                    tags=["docs", "architecture"],
                )
            )
            if len(records) >= limit:
                return records
    return records


def extract_code_files(repo: Path, limit: int) -> list[dict[str, Any]]:
    roots = [repo / "src", repo / "test", repo / "tests"]
    records: list[dict[str, Any]] = []
    for root in roots:
        if not root.exists():
            continue
        for path in sorted(p for p in root.rglob("*") if p.is_file() and p.suffix in TEXT_EXTS):
            rel = path.relative_to(repo).as_posix()
            text = path.read_text(encoding="utf-8", errors="ignore")
            if len(text.strip()) < 300:
                continue
            excerpt = clean(text, 10000)
            user = (
                "Analyse ce fichier boby comme si tu preparais une modification future. "
                "Donne: responsabilite du fichier, invariants, risques de regression, tests proches.\n\n"
                f"Fichier: {rel}\n\n{excerpt}"
            )
            assistant = (
                f"Fichier {rel}.\n"
                "Analyse attendue: identifier la surface publique, les dependances, les invariants "
                "a preserver, et les tests node:test ou UI a lancer avant merge.\n\n"
                f"Excerpt source:\n{excerpt}"
            )
            records.append(
                chat_record(
                    rec_id=stable_id(rel, "file-analysis", prefix="file"),
                    source="repo_file",
                    kind="code_analysis",
                    user=user,
                    assistant=assistant,
                    metadata={"path": rel},
                    tags=["code_analysis", *tag_files([rel])],
                )
            )
            if len(records) >= limit:
                return records
    return records


def dedupe(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for rec in records:
        prompt = rec["messages"][1]["content"]
        key = re.sub(r"\s+", " ", prompt).strip().lower()[:1000]
        if key in seen:
            continue
        seen.add(key)
        out.append(rec)
    return out


def sample_dataset(sources: list[list[dict[str, Any]]], limit: int, holdout_size: int) -> list[dict[str, Any]]:
    # Les sources minoritaires participent avant la troncature. Une seule section
    # ou formulation d'un même fichier/commit ne doit pas trahir le jeu de test.
    mixed = dedupe([row for batch in zip_longest(*sources) for row in batch if row is not None])
    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in mixed:
        meta = row["metadata"]
        key = meta.get("commit") or meta.get("path") or row["id"]
        groups[key].append(row)
    target = min(max(0, holdout_size), min(limit, len(mixed)) // 5)
    train_quota = min(limit, len(mixed)) - target
    by_source: dict[str, list[str]] = defaultdict(list)
    for key, group in groups.items():
        by_source[group[0]["source"]].append(key)
    # Ordre stable indépendant de la position de la source dans le JSONL.
    candidates = [sorted(keys, key=lambda key: stable_id(key)) for keys in by_source.values()]
    candidates.sort(key=len, reverse=True)
    held = set()
    remaining = len(mixed)
    holdout = []
    for batch in zip_longest(*candidates):
        for key in batch:
            if key is None or len(holdout) == target:
                continue
            group = groups[key]
            if remaining - len(group) < train_quota:
                continue
            held.add(key)
            remaining -= len(group)
            holdout.extend(group[:target - len(holdout)])
        if len(holdout) == target:
            break
    # Petit corpus sans sous-ensemble de tailles exactes : garder au moins un
    # groupe de chaque côté, même si le nombre total de lignes diminue.
    if target and not held and len(groups) > 1:
        key = min(groups, key=lambda k: len(groups[k]))
        held.add(key)
        holdout = groups[key][:target]
    held_ids = {row["id"] for key in held for row in groups[key]}
    training = [row for row in mixed if row["id"] not in held_ids][:limit - len(holdout)]
    return [dict(row, split="train") for row in training] + [dict(row, split="holdout") for row in holdout]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", default=str(ROOT))
    parser.add_argument("--out", default=str(ROOT / "classroom" / "datasets" / "raw" / "problems_v1.jsonl"))
    parser.add_argument("--holdout-out", default=str(ROOT / "classroom" / "datasets" / "raw" / "holdout_v1.jsonl"))
    parser.add_argument("--max", type=int, default=1000)
    parser.add_argument("--holdout", type=int, default=100)
    args = parser.parse_args()

    repo = Path(args.repo).resolve()
    log_event("phase2", "extract_start", repo=str(repo), max=args.max, holdout=args.holdout)
    if args.max <= 0 or args.holdout < 0:
        parser.error("--max doit être positif et --holdout non négatif")
    records = sample_dataset([
        extract_commits(repo, args.max), extract_training_tasks(repo), extract_evals(repo, args.max),
        extract_docs(repo, args.max), extract_code_files(repo, args.max),
    ], args.max, args.holdout)

    out = Path(args.out)
    write_jsonl(out, records)
    holdout = [r for r in records if r["split"] == "holdout"]
    write_jsonl(Path(args.holdout_out), holdout)
    by_source: dict[str, int] = {}
    for rec in records:
        by_source[rec["source"]] = by_source.get(rec["source"], 0) + 1
    log_event("phase2", "extract_complete", total=len(records), holdout=len(holdout), by_source=by_source)
    print(json.dumps({"total": len(records), "holdout": len(holdout), "by_source": by_source}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
