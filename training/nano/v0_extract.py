"""Extraction du code depuis une generation en PREREMPLISSAGE de bloc.

Le protocole officiel EvalPlus prefixe le tour assistant jusqu a ```python : la sortie
du modele EST donc le corps du bloc, termine par ```. L extraction correcte est
"tout ce qui precede le premier ```".

Ce fichier existe parce que `evalplus.sanitize` (tree-sitter) est mono-thread et n avait
rien ecrit apres 33 min sur 16 400 echantillons. Il n est utilise QU APRES avoir reproduit
exactement le score que sanitize donne sur le fichier greedy : 0.585 / 0.543.
"""
import json, pathlib, sys

src, dst = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
n = 0
with dst.open("w") as w:
    for line in src.open():
        d = json.loads(line)
        s = d["solution"]
        d["solution"] = s.split("```")[0]
        w.write(json.dumps(d) + "\n"); n += 1
print(f"[extract] {n} -> {dst}")
