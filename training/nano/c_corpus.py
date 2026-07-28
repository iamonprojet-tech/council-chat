"""Corpus du pilote — amendements b), c), d) du pré-enregistrement.

Populations TRAIN (444) : 113 replay-vérifié · 27 replay-greedy · 108 RS frais (86+22) ·
196 queue C-DAgger. Pondération UNIFORME par problème : 1 à 3 représentants distincts
par AST, un seul est vu par époque (rotation), le principal = plus forte log-prob sous
BASE. Le format est le protocole OFFICIEL, et l'égalité byte-à-byte entre le préfixe
d'entraînement (encode de v0_sft) et le prompt d'inférence (make_raw_chat_prompt, stocké
par c_sample dans train_verified_n100.jsonl) est PROUVÉE à l'exécution, pas supposée —
c'est l'erreur des 31 % de préfixes périmés du premier pilote.

Deux phases : --emit-candidates (pour c_logprob), puis --build avec les log-probs.
"""

from __future__ import annotations

import argparse
import ast
import json
import pathlib

from transformers import AutoTokenizer

INSTRUCTION_PREFIX = ("Please provide a self-contained Python script that solves the "
                      "following problem in a markdown code block:")
RESPONSE_PREFIX = ("Below is a Python script with a self-contained function that solves "
                   "the problem and passes corresponding tests:")


def user_content(text: str, test0: str) -> str:
    task = '"""\n' + text + "\n" + test0 + '\n"""\n'
    return f"{INSTRUCTION_PREFIX}\n```\n{task.strip()}\n```\n"


def target_of(code: str) -> str:
    return f"{RESPONSE_PREFIX}\n```python\n{code.rstrip()}\n```\n"


def ast_key(code: str) -> str:
    try:
        return ast.dump(ast.parse(code))
    except SyntaxError:
        return code


def dedup_reps(sols: list[str]) -> list[str]:
    """Solutions distinctes par AST, ordre d'apparition conservé."""
    seen, reps = set(), []
    for s in sols:
        k = ast_key(s)
        if k not in seen:
            seen.add(k)
            reps.append(s)
    return reps


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--harvest", required=True)
    ap.add_argument("--verified100", required=True)
    ap.add_argument("--train-split", required=True)
    ap.add_argument("--topup-ids", required=True)
    ap.add_argument("--model", required=True, help="tokenizer pour la preuve de format")
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--emit-candidates", action="store_true")
    ap.add_argument("--logprobs", help="sortie de c_logprob.py (requis pour --build)")
    ap.add_argument("--c-dagger", help="c_dagger_clean.jsonl (optionnel : émet aussi HYBRID)")
    args = ap.parse_args()

    H = {r["task_id"]: r for r in map(json.loads, open(args.harvest))}
    V = {r["task_id"]: r for r in map(json.loads, open(args.verified100))}
    train = [json.loads(l)["task_id"] for l in open(args.train_split)]
    topup = {json.loads(l)["task_id"] for l in open(args.topup_ids)}

    fails = {t for t in train if H[t]["n_ok"] < H[t]["n_tests"]}
    rep113 = [t for t in train if t not in fails and V[t]["verified"]]
    rep27 = [t for t in train if t not in fails and not V[t]["verified"]]
    fresh = [t for t in train if t in fails and V[t]["verified"]]
    assert (len(rep113), len(rep27), len(fresh)) == (113, 27, 108), \
        f"partition inattendue : {len(rep113)}/{len(rep27)}/{len(fresh)}"

    # ---- PREUVE DE FORMAT : préfixe d'entraînement == prompt d'inférence, byte à byte.
    tok = AutoTokenizer.from_pretrained(args.model)
    probe = rep113[0]
    train_prefix = tok.apply_chat_template(
        [{"role": "user", "content": user_content(H[probe]["text"], H[probe]["tests"][0])}],
        tokenize=False, add_generation_prompt=True) + f"{RESPONSE_PREFIX}\n```python\n"
    stored = V[probe]["prompt"]
    assert train_prefix == stored, (
        "PRÉFIXE D'ENTRAÎNEMENT ≠ PROMPT D'INFÉRENCE — STOP.\n"
        f"train: {train_prefix!r}\nstocké: {stored!r}")
    print("[format] préfixe entraînement == prompt inférence (byte à byte) : PROUVÉ")

    outd = pathlib.Path(args.out_dir)
    outd.mkdir(parents=True, exist_ok=True)

    reps = {}
    for t in rep113 + fresh:
        reps[t] = dedup_reps(V[t]["verified"])[:16]  # plafond large avant log-prob
    for t in rep27:
        reps[t] = [H[t]["gen_code"]]

    if args.emit_candidates:
        with (outd / "candidates.jsonl").open("w") as w:
            for t, sols in reps.items():
                for k, s in enumerate(sols):
                    w.write(json.dumps({"task_id": t, "cand_id": k,
                                        "prompt": user_content(H[t]["text"], H[t]["tests"][0]),
                                        "target": target_of(s)}) + "\n")
        n = sum(len(s) for s in reps.values())
        print(f"[candidats] {n} candidats sur {len(reps)} problèmes -> candidates.jsonl")
        return

    assert args.logprobs, "--build exige --logprobs"
    LP = {}
    for r in map(json.loads, open(args.logprobs)):
        LP[(r["task_id"], r["cand_id"])] = r["logprob"] / max(r["n_tok"], 1)

    def row(t: int, group: str, sols: list[str]) -> dict:
        # principal = plus forte log-prob moyenne par token sous BASE ; 3 max (amendement d)
        order = sorted(range(len(sols)), key=lambda k: -LP.get((t, k), float("-inf")))[:3]
        return {"task_id": t, "group": group,
                "prompt": user_content(H[t]["text"], H[t]["tests"][0]),
                "targets": [target_of(sols[k]) for k in order]}

    replay = [row(t, "replay", reps[t]) for t in rep113] + \
             [row(t, "replay_greedy", reps[t]) for t in rep27]
    rs = replay + [row(t, "fresh", reps[t]) for t in fresh]

    with (outd / "replay_only.jsonl").open("w") as w:
        for r in replay:
            w.write(json.dumps(r) + "\n")
    with (outd / "rs_sft.jsonl").open("w") as w:
        for r in rs:
            w.write(json.dumps(r) + "\n")
    print(f"[corpus] REPLAY-ONLY {len(replay)} problèmes | RS-SFT {len(rs)} problèmes")

    if args.c_dagger:
        cd = [json.loads(l) for l in open(args.c_dagger)]
        # amendement c) : HYBRID = MÊMES RS frais + C-DAgger, qui DÉPLACE du replay
        # (jamais des RS), à budget total égal. Le retrait se fait ici, par problèmes
        # replay ENTIERS (pondération uniforme préservée), apparié sur les tokens
        # supervisés du représentant principal. L'écart résiduel est rapporté.
        def ntok(r: dict) -> int:
            return len(tok(r["targets"][0], add_special_tokens=False)["input_ids"]) + 1

        crows = [{"task_id": r["task_id"], "group": "c_dagger",
                  "prompt": user_content(r["text"], r["tests"][0]),
                  "targets": [target_of(r["fix"])]} for r in cd]
        c_tok = sum(ntok(r) for r in crows)
        import random
        rng = random.Random(0)
        pool = replay[:]
        rng.shuffle(pool)
        dropped, freed = [], 0
        while pool and freed < c_tok:
            r = pool.pop()
            dropped.append(r)
            freed += ntok(r)
        keep_ids = {r["task_id"] for r in replay} - {r["task_id"] for r in dropped}
        hybrid = [r for r in rs if r["group"] == "fresh"] + crows + \
                 [r for r in replay if r["task_id"] in keep_ids]
        with (outd / "hybrid.jsonl").open("w") as w:
            for r in hybrid:
                w.write(json.dumps(r) + "\n")
        print(f"[corpus] HYBRID {len(hybrid)} lignes dont {len(crows)} C-DAgger "
              f"(+{c_tok} tok) ; replay retiré : {len(dropped)} problèmes (−{freed} tok, "
              f"écart {freed - c_tok:+d}) : {sorted(r['task_id'] for r in dropped)}")


if __name__ == "__main__":
    main()
