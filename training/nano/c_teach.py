"""Correction on-policy par deux professeurs adversariaux, arbitrée par l'interpréteur.

Étape 3-4 du pilote C. Le professeur n'enseigne PAS « voici la solution parfaite » : il
répond à « dans l'état où l'élève vient réellement d'arriver, quelle est l'action minimale
qui le remet sur une trajectoire correcte ».

Deux appels par item, et les deux profs ne voient PAS le travail l'un de l'autre :
  - claude : diagnostic d'UNE ligne + correction MINIMALE du code de l'élève ;
  - codex  : assertions adversariales INDÉPENDANTES, sans jamais voir la correction.
Si codex voyait la correction il la validerait par construction ; c'est tout l'intérêt
qu'il travaille en aveugle.

Une correction n'est CONSERVÉE que si les quatre portes passent, dans cet ordre :
  1. elle passe les assertions MBPP d'origine ;
  2. elle passe les assertions indépendantes de codex ;
  3. elle est plus LOCALE qu'une réécriture (distance d'édition < seuil du rewrite) ;
  4. elle n'est pas vide (elle diffère réellement du code de l'élève).
La porte 2 est celle qui a un coût : elle rejette les corrections qui surapprennent les
3 assertions de MBPP. Un patch minimal qui passe ne prouve QUE la suffisance sur ces
suites — pas la cause racine.

Reprise : le fichier de sortie est append-only et les task_id déjà traités sont sautés.
"""

from __future__ import annotations

import argparse
import difflib
import json
import pathlib
import re
import subprocess
import sys
import time

NO_TOOLS = ("N'utilise AUCUN outil, AUCUNE recherche web, AUCUNE commande shell, "
            "AUCUNE lecture de fichier. Produis directement la réponse demandée.\n\n")

P_FIX = """Un petit modèle a écrit du code Python qui ÉCHOUE. Ta tâche : la correction MINIMALE.

ÉNONCÉ
{text}

TESTS QUI DOIVENT PASSER
{tests}

CODE DE L'ÉLÈVE (fautif)
```python
{code}
```

CE QUE L'INTERPRÉTEUR A DIT
{detail}

Réponds EXACTEMENT dans ce format, rien d'autre. Le diagnostic doit être EN ANGLAIS :
tout le contexte de l'élève est anglais (énoncé, code, benchmark d'évaluation), une
phrase française décalerait la distribution de ce qu'il apprend.
DIAGNOSTIC: <one single sentence in ENGLISH, 20 words max, the cause of the failure>
```python
<le code corrige, complet et executable>
```

Contrainte forte : change le MOINS de choses possible dans le code de l'élève. Garde ses
noms, sa structure, son approche. Si son approche est irrécupérable, réécris — mais
seulement dans ce cas."""

P_TESTS = """Voici un énoncé de programmation Python et une signature de fonction.
Écris des assertions de test ADVERSARIALES qui vérifient l'énoncé.

ÉNONCÉ
{text}

SIGNATURE (deduite des tests existants)
{tests}

Réponds EXACTEMENT dans ce format, rien d'autre : un seul bloc de code contenant 4 à 6
lignes `assert`, chacune sur une ligne, sans commentaire, sans fonction, sans import
autre que la stdlib.

```python
assert ...
```

Vise les cas limites que l'énoncé implique : vide, un seul élément, valeurs négatives,
doublons, bornes. N'invente AUCUN comportement que l'énoncé ne dit pas. Si tu n'es pas
sûr du résultat attendu pour un cas, ne l'écris pas."""

FENCE_RE = re.compile(r"```(?:python)?\s*\n(.*?)```", re.S)
DIAG_RE = re.compile(r"DIAGNOSTIC\s*:\s*(.+)")

RUNNER = r"""
import sys, json
src, setup, asserts = json.loads(sys.stdin.read())
ns = {}
try:
    exec(compile(src, "<t>", "exec"), ns)
    if setup:
        exec(setup, ns)
except BaseException as e:
    print(json.dumps({"ok": False, "n_ok": 0, "why": f"{type(e).__name__}: {e}"}))
    sys.exit()
n = 0
for a in asserts:
    try:
        exec(a, ns)
        n += 1
    except BaseException:
        pass
print(json.dumps({"ok": n == len(asserts), "n_ok": n, "why": ""}))
"""


def fence(raw: str) -> str:
    m = FENCE_RE.search(raw)
    return m.group(1).strip() if m else ""


def run_asserts(src: str, setup: str, asserts: list[str]) -> dict:
    if not asserts:
        return {"ok": False, "n_ok": 0, "why": "aucune assertion"}
    try:
        r = subprocess.run([sys.executable, "-c", RUNNER], input=json.dumps([src, setup, asserts]),
                           capture_output=True, text=True, timeout=20)
        return json.loads(r.stdout.strip().splitlines()[-1])
    except (subprocess.TimeoutExpired, ValueError, IndexError, json.JSONDecodeError):
        return {"ok": False, "n_ok": 0, "why": "timeout"}


def call(teacher: str, prompt: str, timeout: int) -> str:
    cmd = (["claude", "-p", prompt] if teacher == "claude"
           else ["codex", "exec", "--skip-git-repo-check", NO_TOOLS + prompt])
    try:
        # stdin=DEVNULL obligatoire : `codex exec` lit stdin comme entrée supplémentaire
        # et bloque jusqu'au timeout si on le laisse ouvert.
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout,
                           stdin=subprocess.DEVNULL)
        return r.stdout
    except subprocess.TimeoutExpired:
        return ""


def locality(before: str, after: str) -> float:
    """1.0 = identique, 0.0 = totalement réécrit. Sert de porte de minimalité."""
    return difflib.SequenceMatcher(None, before.split(), after.split()).ratio()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--harvest", required=True)
    ap.add_argument("--ids", required=True, help="jsonl des task_id retenus pour le pilote")
    ap.add_argument("--out", required=True)
    ap.add_argument("--role", required=True, choices=["fix", "tests"])
    ap.add_argument("--timeout", type=int, default=180)
    args = ap.parse_args()

    rows = {r["task_id"]: r for r in map(json.loads, open(args.harvest))}
    keep = [json.loads(l)["task_id"] for l in open(args.ids)]
    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    done = ({json.loads(l)["task_id"] for l in out.open()} if out.exists() else set())
    todo = [t for t in keep if t not in done]
    print(f"[{args.role}] {len(todo)} a faire ({len(done)} deja faits)", flush=True)

    t0 = time.monotonic()
    with out.open("a") as w:
        for i, tid in enumerate(todo):
            r = rows[tid]
            tests = "\n".join(r["tests"])
            if args.role == "fix":
                raw = call("claude", P_FIX.format(text=r["text"], tests=tests,
                                                  code=r["gen_code"][:2000],
                                                  detail=r["detail"][:300]), args.timeout)
                m = DIAG_RE.search(raw)
                rec = {"task_id": tid, "diagnostic": (m.group(1).strip()[:200] if m else ""),
                       "fix": fence(raw), "raw_len": len(raw)}
            else:
                raw = call("codex", P_TESTS.format(text=r["text"], tests=tests), args.timeout)
                body = fence(raw)
                rec = {"task_id": tid,
                       "adv": [ln.strip() for ln in body.split("\n")
                               if ln.strip().startswith("assert")][:6],
                       "raw_len": len(raw)}
            w.write(json.dumps(rec) + "\n")
            w.flush()
            el = time.monotonic() - t0
            print(f"  {i + 1}/{len(todo)} {tid} | {el:.0f}s | {el / (i + 1):.1f}s/item "
                  f"| ETA {(len(todo) - i - 1) * el / (i + 1) / 60:.0f}min", flush=True)


if __name__ == "__main__":
    main()
