"""Harnais CRUXEval-O (métrique PRIMAIRE du VERROU 0) — protocole officiel, pas une approximation.

Tout ce qui suit est copié du dépôt de référence `facebookresearch/cruxeval` (branche main,
lu le 2026-07-27), pas reconstitué de mémoire :
  - le prompt direct 2-shot         -> prompts.py : `make_direct_output_prompt`
  - l'extraction de la réponse      -> inference/tasks/output_prediction.py :
                                       `OutputPrediction.postprocess_generation` (+ stop word
                                       "[/ANSWER]" déclaré dans `__init__`)
  - le verdict et sa garde anti-écho-> evaluation/utils_general.py : `evaluate_score`, mode "output"
  - le timeout de 3 s               -> evaluation/utils_execute.py : `check_correctness`

Deux écarts assumés au dépôt de référence, tous deux imposés par le VERROU 0 :
  - génération GREEDY 1 échantillon au lieu de temperature 0.2/0.8 × 10 échantillons : le verrou
    est un test APPARIÉ entre checkpoints, le bruit d'échantillonnage y est du poison ;
  - verdict rendu dans un vrai sous-processus (`subprocess`) plutôt que via le `reliability_guard`
    en processus, qui n'isole rien : on exécute du code produit par un modèle.

Discipline du projet : `--oracle` fait passer la VÉRITÉ TERRAIN dans le même chemin
d'extraction et de verdict. S'il ne rend pas ~100%, aucun chiffre produit par ce fichier n'a
de valeur.
"""

from __future__ import annotations

import argparse
import json
import os
import pathlib
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import torch
from datasets import load_dataset
from transformers import AutoModelForCausalLM, AutoTokenizer

# VERBATIM de cruxeval/prompts.py, `make_direct_output_prompt`. Ne pas « améliorer » : toute
# retouche décale la distribution du prompt et rend les chiffres incomparables aux publiés.
PROMPT = """You are given a Python function and an assertion containing an input to the function. Complete the assertion with a literal (no unsimplified expressions, no function calls) containing the output when executing the provided code on the given input, even if the function is incorrect or incomplete. Do NOT output any extra information. Provide the full assertion with the correct output in [ANSWER] and [/ANSWER] tags, following the examples.

[PYTHON]
def f(n):
    return n
assert f(17) == ??
[/PYTHON]
[ANSWER]
assert f(17) == 17
[/ANSWER]

[PYTHON]
def f(s):
    return s + "a"
assert f("x9j") == ??
[/PYTHON]
[ANSWER]
assert f("x9j") == "x9ja"
[/ANSWER]

[PYTHON]
{code}
assert f({input}) == ??
[/PYTHON]
[ANSWER]
"""

TIMEOUT = 3  # secondes, valeur officielle de check_correctness


def extract(raw: str) -> str:
    """Réponse entre [ANSWER] et [/ANSWER], d'où on tire le littéral après "==".

    Le dépôt officiel obtient la borne droite par un stop word "[/ANSWER]" au moment de la
    génération ; couper le texte décodé au même endroit est équivalent et n'impose rien au
    générateur. La borne gauche est déjà la fin du prompt. En mode direct (non-CoT) le dépôt ne
    redécoupe PAS sur "[ANSWER]" : on ne le fait pas non plus, même quand le modèle bavarde.
    """
    raw = raw.split("[/ANSWER]")[0]
    if "==" in raw:
        raw = raw.split("==")[1].strip()
    return raw.strip()


def verdict(job: tuple[str, str, str, str]) -> int:
    """Vrai/faux par EXÉCUTION, dans un sous-processus jetable et borné en temps."""
    code, inp, out, pred = job
    # Garde officielle : recracher l'appel `f(<input>)` au lieu d'un littéral ne compte pas.
    if f"f({inp})" in pred:
        return 0
    program = f"{code}\nassert {out} == {pred}"
    try:
        done = subprocess.run([sys.executable, "-c", program],
                              capture_output=True, timeout=TIMEOUT)
    except subprocess.TimeoutExpired:
        return 0
    return int(done.returncode == 0)


def generate(model_path: str, prompts: list[str], bs: int, max_new: int) -> list[str]:
    """CRUXEval est un banc de COMPLÉTION few-shot : pas de gabarit de chat, même pour un
    modèle instruct — c'est le protocole officiel, et c'est le même traitement pour les trois
    checkpoints comparés."""
    device = "cuda" if torch.cuda.is_available() else "cpu"
    dtype = torch.bfloat16 if device == "cuda" else torch.float32
    tok = AutoTokenizer.from_pretrained(model_path)
    # Padding à gauche : sinon le prompt de chaque ligne finit à un offset différent et la
    # découpe `gen[:, n_prompt:]` devient fausse (silencieusement).
    tok.padding_side = "left"
    if tok.pad_token_id is None:
        tok.pad_token = tok.eos_token
    model = AutoModelForCausalLM.from_pretrained(model_path, dtype=dtype).to(device)
    model.eval()
    print(f"[{model_path}] device={device} dtype={dtype} bs={bs} max_new={max_new} "
          f"=> régime complétion brute (protocole officiel CRUXEval)", flush=True)

    raws: list[str] = []
    t0 = time.monotonic()
    for start in range(0, len(prompts), bs):
        batch = prompts[start: start + bs]
        enc = tok(batch, return_tensors="pt", padding=True).to(device)
        with torch.no_grad():
            # repetition_penalty=1.0 EXPLICITE. Le generation_config.json de Qwen2.5-Instruct
            # porte 1.05, et RepetitionPenaltyLogitsProcessor reste actif même sous
            # do_sample=False : le décodage ne serait PAS greedy, et la pénalité tomberait
            # justement sur la recopie verbatim de l'input, qui fait le gros de la réponse
            # attendue ici. Mesuré : 4 sorties sur 8 changent sans cette ligne.
            gen = model.generate(**enc, max_new_tokens=max_new, do_sample=False,
                                 repetition_penalty=1.0, pad_token_id=tok.pad_token_id)
        raws += tok.batch_decode(gen[:, enc["input_ids"].shape[1]:], skip_special_tokens=True)
        el = time.monotonic() - t0
        print(f"  {len(raws)}/{len(prompts)} | {el:.0f}s | {el / len(raws):.1f}s/item | "
              f"ETA {(len(prompts) - len(raws)) * el / len(raws) / 60:.0f}min", flush=True)
    return raws


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model")
    ap.add_argument("--out", required=True)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--bs", type=int, default=32)
    # 160 et non 96 : la ligne `assert f(<input>) == <sortie>` que le modèle doit RECOPIER fait
    # jusqu'à 102 tokens Qwen sur les 800 items (médiane 23, p99 73). À 96, un item est
    # inatteignable par construction et les littéraux longs sont coupés en plein milieu —
    # faux négatif pur. Le surcoût sur GPU est négligeable (arrêt à l'EOS).
    ap.add_argument("--max-new", type=int, default=160)
    ap.add_argument("--oracle", action="store_true",
                    help="n'appelle aucun modèle : fait passer la vérité terrain dans le même "
                         "chemin d'extraction et de verdict (valide le harnais)")
    ap.add_argument("--show-prompt", action="store_true", help="affiche le 1er prompt et sort")
    args = ap.parse_args()

    docs = list(load_dataset("cruxeval-org/cruxeval")["test"])
    if args.limit:
        docs = docs[: args.limit]
    prompts = [PROMPT.format(code=d["code"], input=d["input"]) for d in docs]

    if args.show_prompt:
        print(prompts[0], end="")
        return

    if args.oracle:
        # Ce qu'un modèle parfait écrirait, mot pour mot dans le format des exemples few-shot.
        raws = [f"assert f({d['input']}) == {d['output']}\n[/ANSWER]" for d in docs]
    else:
        raws = generate(args.model, prompts, args.bs, args.max_new)

    preds = [extract(r) for r in raws]
    # Chaque verdict est un processus à part : les threads ne font qu'attendre, le parallélisme
    # est réel. L'hôte GPU a 256 cœurs, on ne les laisse pas dormir.
    with ThreadPoolExecutor(max_workers=os.cpu_count()) as pool:
        corrects = list(pool.map(verdict, [(d["code"], d["input"], d["output"], p)
                                           for d, p in zip(docs, preds)]))
        # Bruit APRÈS la réponse (le modèle n'a pas fermé par "[/ANSWER]") : le dépôt officiel
        # ne recoupe pas, l'assertion devient une SyntaxError et une bonne réponse est comptée
        # fausse. Canal de faux négatif purement FORMAT — donc le seul qui puisse diverger
        # entre EXEC et CONTROL sans rapport avec la sémantique. On le chiffre au lieu de le
        # supposer nul ; le score officiel ci-dessous reste inchangé.
        bavards = [i for i, p in enumerate(preds) if not corrects[i] and "\n" in p]
        recup = sum(pool.map(verdict, [(docs[i]["code"], docs[i]["input"], docs[i]["output"],
                                        preds[i].split("\n")[0]) for i in bavards]))

    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w") as w:
        for d, pred, ok in zip(docs, preds, corrects):
            w.write(json.dumps({"id": d["id"], "pred": pred, "correct": ok}) + "\n")

    n = len(docs)
    unparsed = sum(1 for r in raws if "==" not in r.split("[/ANSWER]")[0])
    echoed = sum(1 for d, p in zip(docs, preds) if f"f({d['input']})" in p)
    print(f"[fini] n={n} | accuracy={100 * sum(corrects) / n:.1f}% "
          f"({sum(corrects)}/{n}) | non parsables (aucun '==')={unparsed} | "
          f"appels recrachés (garde officielle)={echoed} | "
          f"bavards={len(bavards)} dont justes à la 1re ligne={recup} | -> {out}")


if __name__ == "__main__":
    main()
