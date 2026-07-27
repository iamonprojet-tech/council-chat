"""Génère en continu des données d'entraînement vérifiées, via les profs CLI.

Contrainte mesurée qui dicte tout : le débit de prof est de ~63 tokens/s et il
NE PARALLÉLISE PAS (6 flux simultanés = x0.88 d'un seul). C'est donc la ressource
rare et irrécupérable : chaque heure sans génération est perdue pour de bon.
Ce script démarre donc avant le reste et tourne en fond, reprenable.

Chaque item est VÉRIFIÉ par exécution réelle des tests avant d'être conservé :
un prof qui se trompe ne pollue pas le corpus. L'oracle est gratuit, on s'en sert.

Format de sortie (JSONL, un objet par ligne) :
  {task_id, theme, prompt, solution, tests, reasoning, teacher, verified, n_tokens}
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import subprocess
import sys
import tempfile
import time

DATA = pathlib.Path("/home/ubuntu/nano-data")
OUT = DATA / "teach"
OUT.mkdir(parents=True, exist_ok=True)

# On demande une STRATÉGIE CONDENSÉE plutôt qu'un monologue : à 600M, une trace
# verbeuse brûle du contexte et dérive. 2-4 lignes de raisonnement dense.
TEMPLATE = """Produis exactement {k} exercices Python indépendants sur le thème : {theme}.

Format STRICT pour chacun, sans aucun texte hors des balises :

<item>
<prompt>
Énoncé court et non ambigu, en français. Signature imposée avec type hints.
</prompt>
<reasoning>
2 à 4 lignes DENSES : l'approche, la structure de données choisie, la complexité.
Pas de monologue, pas de "réfléchissons". Des affirmations.
</reasoning>
<solution>
def nom_exact(...) -> ...:
    \"\"\"Docstring.\"\"\"
    # implémentation complète
</solution>
<tests>
assert nom_exact(...) == ...
assert nom_exact(...) == ...
# au moins 4 assertions dont un cas limite
</tests>
</item>

Contraintes : uniquement la bibliothèque standard. Difficulté variée, du trivial à l'algorithmique.
Aucune dépendance entre exercices. Aucun input() ni accès réseau."""

THEMES = [
    "manipulation de chaînes et parsing", "listes, tuples, slicing",
    "dictionnaires et comptage", "ensembles et déduplication",
    "récursion et backtracking", "arithmétique et théorie des nombres",
    "tri et recherche", "piles et files", "arbres binaires simples",
    "graphes : parcours BFS/DFS", "programmation dynamique élémentaire",
    "dates et durées avec datetime", "itertools et générateurs",
    "expressions régulières", "fichiers texte et CSV en mémoire",
    "gestion d'erreurs et validation d'entrées", "décorateurs simples",
    "classes, dataclasses et méthodes spéciales", "matrices en listes de listes",
    "bits et masques binaires", "fenêtres glissantes", "deux pointeurs",
    "hachage et mémoïsation", "géométrie 2D élémentaire",
    "encodage, compression naïve", "files de priorité avec heapq",
    "unions-find élémentaire", "chaînes : palindromes et anagrammes",
    "statistiques descriptives", "conversions de bases",
]

ITEM_RE = re.compile(r"<item>(.*?)</item>", re.S)
FIELD_RE = {k: re.compile(rf"<{k}>(.*?)</{k}>", re.S) for k in
            ("prompt", "reasoning", "solution", "tests")}


# Sur cet hôte, le sandbox bwrap de codex ne peut pas créer de namespaces utilisateur :
# codex sort en silence (exit 0, sortie vide) dès qu'il lance un outil, et
# `--sandbox read-only` l'empêche même d'écrire sa propre session. Contournement validé,
# sans aucun flag de bypass : lui interdire les outils dans le prompt.
NO_TOOLS = ("N'utilise AUCUN outil, AUCUNE recherche web, AUCUNE commande shell, "
            "AUCUNE lecture de fichier. Produis directement la réponse demandée.\n\n")


def call_teacher(teacher: str, prompt: str, timeout: int) -> str:
    """Un seul flux : le parallélisme n'apporte rien (mesuré)."""
    if teacher == "claude":
        cmd = ["claude", "-p", prompt]
    elif teacher == "codex":
        cmd = ["codex", "exec", "--skip-git-repo-check", NO_TOOLS + prompt]
    else:
        raise ValueError(teacher)
    try:
        # stdin=DEVNULL est obligatoire : codex exec lit stdin comme entrée
        # supplémentaire et bloque jusqu'au timeout si on le laisse ouvert.
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout,
                           stdin=subprocess.DEVNULL)
        return r.stdout
    except subprocess.TimeoutExpired:
        return ""


def verify(solution: str, tests: str, timeout: int = 10) -> tuple[bool, str]:
    """Exécute réellement les tests. L'oracle est gratuit, il tranche."""
    code = solution + "\n\n" + tests + "\n"
    with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False) as f:
        f.write(code)
        path = f.name
    try:
        r = subprocess.run([sys.executable, path], capture_output=True,
                           text=True, timeout=timeout)
        return r.returncode == 0, (r.stderr or "")[-300:]
    except subprocess.TimeoutExpired:
        return False, "timeout"
    finally:
        pathlib.Path(path).unlink(missing_ok=True)


def parse(raw: str) -> list[dict]:
    out = []
    for block in ITEM_RE.findall(raw):
        item = {}
        for k, rx in FIELD_RE.items():
            m = rx.search(block)
            if not m:
                break
            item[k] = m.group(1).strip()
        else:
            out.append(item)
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--teacher", default="claude", choices=["claude", "codex"])
    ap.add_argument("--k", type=int, default=6, help="exercices par appel")
    ap.add_argument("--hours", type=float, default=96.0)
    ap.add_argument("--timeout", type=int, default=900)
    args = ap.parse_args()

    out_file = OUT / f"{args.teacher}.jsonl"
    seen = 0
    if out_file.exists():
        seen = sum(1 for _ in out_file.open())
    print(f"[{args.teacher}] reprise : {seen} items déjà en base", flush=True)

    deadline = time.monotonic() + args.hours * 3600
    kept = rejected = calls = 0
    t_start = time.monotonic()

    with out_file.open("a", encoding="utf-8") as w:
        i = seen
        while time.monotonic() < deadline:
            theme = THEMES[i % len(THEMES)]
            raw = call_teacher(args.teacher, TEMPLATE.format(k=args.k, theme=theme), args.timeout)
            calls += 1
            items = parse(raw)
            if not items:
                print(f"[{args.teacher}] appel {calls} : 0 item parsé "
                      f"({len(raw)} octets) — format non respecté", flush=True)
                i += 1
                continue
            for it in items:
                ok, err = verify(it["solution"], it["tests"])
                if not ok:
                    rejected += 1
                    continue
                rec = {
                    "task_id": f"{args.teacher}-{i:06d}-{kept:04d}",
                    "theme": theme, "teacher": args.teacher, "verified": True,
                    **it,
                }
                w.write(json.dumps(rec, ensure_ascii=False) + "\n")
                kept += 1
            w.flush()
            el = (time.monotonic() - t_start) / 3600
            rate = kept / el if el > 0 else 0
            print(f"[{args.teacher}] appel {calls} | gardés {kept} | rejetés {rejected} "
                  f"| {rate:.0f} items/h | {el:.2f}h écoulées", flush=True)
            i += 1

    print(f"[{args.teacher}] FIN : {kept} gardés, {rejected} rejetés "
          f"(taux de rejet {rejected / max(1, kept + rejected) * 100:.0f}%)", flush=True)


if __name__ == "__main__":
    main()
