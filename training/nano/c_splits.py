"""Découpage TRAIN / DEV-FAMILY / SEALED, par FAMILLES entières.

Trois populations disjointes, et la raison de chacune :

  SEALED     = les 378 problèmes qui composent EvalPlus mbpp. Retirés de l'entraînement
               car MBPP+ en dérive : entraîner dessus rendrait MBPP+ ininterprétable comme
               garde-fou. Évalués UNE SEULE FOIS, après gel complet du protocole.
  DEV-FAMILY = des FAMILLES ENTIÈRES retirées de TRAIN. Sert à choisir le checkpoint et les
               hyperparamètres. Découper par familles et non au hasard est ce qui rend le
               mot « généralisation » honnête : sinon on tient à l'écart des jumeaux.
  TRAIN      = le reste.

Une « famille » = la signature d'opérations de la SOLUTION DE RÉFÉRENCE (builtins et
méthodes appelés + structures de contrôle). Deux problèmes qui exigent les mêmes primitives
sont dans la même famille, même si leurs énoncés diffèrent. C'est grossier mais vérifiable,
et ça se lit dans le rapport — contrairement à un clustering d'embeddings.
"""

from __future__ import annotations

import argparse
import ast
import collections
import json
import pathlib
import random


def signature(src: str) -> tuple:
    """Primitives exigées par la solution de référence. Noms et constantes ignorés."""
    try:
        tree = ast.parse(src)
    except SyntaxError:
        return ("<illisible>",)
    ops = set()
    for n in ast.walk(tree):
        if isinstance(n, ast.Attribute):
            ops.add("." + n.attr)
        elif isinstance(n, ast.Call) and isinstance(n.func, ast.Name):
            ops.add(n.func.id)
        elif isinstance(n, (ast.For, ast.While)):
            ops.add("<boucle>")
        elif isinstance(n, ast.If):
            ops.add("<si>")
        elif isinstance(n, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
            ops.add("<comprehension>")
        elif isinstance(n, ast.Subscript):
            ops.add("<index>")
    return tuple(sorted(ops)) or ("<vide>",)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--harvest", required=True, help="jsonl de la recolte (contient ref et task_id)")
    ap.add_argument("--sealed-ids", required=True, help="jsonl des task_id EvalPlus mbpp")
    ap.add_argument("--out", required=True, help="dossier de sortie")
    ap.add_argument("--dev-frac", type=float, default=0.25)
    ap.add_argument("--seed", type=int, default=0)
    args = ap.parse_args()

    rows = {r["task_id"]: r for r in map(json.loads, open(args.harvest))}
    sealed = {json.loads(l)["task_id"] for l in open(args.sealed_ids)}
    rest = sorted(set(rows) - sealed)
    print(f"[population] total={len(rows)} | SEALED={len(sealed)} | disponible={len(rest)}")

    fam = collections.defaultdict(list)
    for t in rest:
        fam[signature(rows[t]["ref"])].append(t)
    fams = sorted(fam, key=lambda k: (-len(fam[k]), str(k)))
    print(f"[familles] {len(fams)} signatures distinctes sur {len(rest)} problemes "
          f"| plus grande={len(fam[fams[0]])} | singletons="
          f"{sum(1 for k in fams if len(fam[k]) == 1)}")

    # On retire des familles ENTIERES jusqu'a la fraction visee. Tirage sur les familles,
    # pas sur les problemes : c'est ce qui garantit qu'aucun jumeau ne traverse la frontiere.
    rng = random.Random(args.seed)
    ordre = list(fams)
    rng.shuffle(ordre)
    dev, cible = [], int(args.dev_frac * len(rest))
    for k in ordre:
        if len(dev) >= cible:
            break
        dev += fam[k]
    dev_fams = {signature(rows[t]["ref"]) for t in dev}
    train = [t for t in rest if signature(rows[t]["ref"]) not in dev_fams]

    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for nom, ids in [("train", sorted(train)), ("dev_family", sorted(dev)),
                     ("sealed", sorted(sealed))]:
        with (out / f"{nom}.jsonl").open("w") as w:
            for t in ids:
                w.write(json.dumps({"task_id": t}) + "\n")
        ech = sum(1 for t in ids if t in rows and rows[t]["status"] != "pass")
        print(f"  {nom:11s} {len(ids):4d} problemes | dont echecs greedy (recolte) : {ech}")

    inter = {signature(rows[t]["ref"]) for t in train} & dev_fams
    print(f"\n[verification] familles communes TRAIN/DEV : {len(inter)} (doit etre 0)")
    print(f"[verification] problemes communs : "
          f"{len(set(train) & set(dev))} / {len(set(train) & sealed)} / {len(set(dev) & sealed)}"
          f"  (train∩dev / train∩sealed / dev∩sealed, tous doivent etre 0)")


if __name__ == "__main__":
    main()
