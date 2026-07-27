"""Élague le vocabulaire de Qwen3 au lieu de réentraîner un BPE.

Hypothèse à tester : les merges de Qwen ont été appris sur des milliers de
milliards de tokens ; notre corpus de 54 Mo est trop petit pour en apprendre
d'aussi bons (mesuré : à vocabulaire égal on est 10,4 % moins bon). Mais son
vocabulaire de 151 669 coûterait 194 M de paramètres d'embeddings, soit 39 % du
budget d'un modèle de 500 M.

Idée : garder les merges de Qwen, ne conserver que les tokens réellement utiles
au Python, et ne payer que ~32k d'embeddings.

Subtilité qui casse tout si on l'ignore : en BPE, un token ne peut être FORMÉ que
si tous ses ancêtres de fusion existent. Garder les tokens fréquents sans leur
fermeture transitive produit un vocabulaire où les tokens longs sont
inatteignables. On calcule donc la fermeture.

On réutilise le pre_tokenizer / decoder / normalizer exacts de Qwen pour que la
comparaison soit honnête : seule la table change.
"""

from __future__ import annotations

import argparse
import collections
import copy
import json
import pathlib

from tokenizers import Tokenizer

DATA = pathlib.Path("/home/ubuntu/nano-data")
SPECIALS = ["<|endoftext|>", "<|pad|>", "<|think|>", "<|/think|>", "<|fim_pre|>", "<|fim_mid|>", "<|fim_suf|>"]


def load_merges(model: dict) -> list[tuple[str, str]]:
    out = []
    for m in model["merges"]:
        if isinstance(m, str):
            a, b = m.split(" ", 1)
        else:
            a, b = m[0], m[1]
        out.append((a, b))
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", type=int, default=32768)
    args = ap.parse_args()

    src = DATA / "tokenizer/qwen3_tokenizer.json"
    spec = json.loads(src.read_text())
    model = spec["model"]
    vocab: dict[str, int] = model["vocab"]
    merges = load_merges(model)
    print(f"Qwen source : {len(vocab):,} tokens, {len(merges):,} merges")

    # 1. Fréquences réelles sur le corpus Python d'entraînement.
    qwen = Tokenizer.from_file(str(src))
    train_text = (DATA / "corpus/py_split_train.txt").read_text(encoding="utf-8")
    inv = {i: t for t, i in vocab.items()}
    freq: collections.Counter[str] = collections.Counter()
    STEP = 400_000
    for i in range(0, len(train_text), STEP):
        for tid in qwen.encode(train_text[i:i + STEP]).ids:
            t = inv.get(tid)
            if t is not None:
                freq[t] += 1
    print(f"tokens distincts vus sur le corpus : {len(freq):,} "
          f"({len(freq) / len(vocab) * 100:.1f}% du vocabulaire de Qwen)")

    # 2. Socle obligatoire : tout l'alphabet byte-level (aucun OOV possible).
    #    Ce sont les tokens de longueur 1 en représentation byte-level.
    base = {t for t in vocab if len(t) == 1}
    print(f"alphabet de base : {len(base)} tokens")

    # 3. Sélection : socle + les plus fréquents jusqu'à la cible.
    budget = args.target - len(SPECIALS) - len(base)
    ranked = [t for t, _ in freq.most_common() if t not in base]
    keep = set(base) | set(ranked[:budget])
    print(f"sélection avant fermeture : {len(keep):,}")

    # 4. Fermeture transitive : pour garder un token, il faut garder la chaîne de
    #    merges qui le fabrique. On remonte de la fin vers le début, car un merge
    #    tardif dépend de résultats de merges antérieurs.
    parents: dict[str, tuple[str, str]] = {}
    for a, b in merges:
        parents.setdefault(a + b, (a, b))
    stack = list(keep)
    added = 0
    while stack:
        t = stack.pop()
        p = parents.get(t)
        if not p:
            continue
        for part in p:
            if part not in keep:
                keep.add(part)
                stack.append(part)
                added += 1
    print(f"fermeture transitive : +{added:,} tokens -> {len(keep):,}")

    # 5. Merges conservés, dans l'ordre d'origine (l'ordre EST la priorité BPE).
    kept_merges = [(a, b) for a, b in merges if a in keep and b in keep and (a + b) in keep]
    print(f"merges conservés : {len(kept_merges):,} / {len(merges):,}")

    # 6. Réindexation contiguë. On ordonne par id Qwen d'origine pour garder
    #    les tokens courts/fréquents en bas, puis on ajoute nos specials.
    ordered = sorted(keep, key=lambda t: vocab[t])
    new_vocab = {t: i for i, t in enumerate(ordered)}
    for s in SPECIALS:
        if s not in new_vocab:
            new_vocab[s] = len(new_vocab)

    out_spec = copy.deepcopy(spec)
    out_spec["model"]["vocab"] = new_vocab
    out_spec["model"]["merges"] = [[a, b] for a, b in kept_merges]
    out_spec["added_tokens"] = [
        {"id": new_vocab[s], "content": s, "single_word": False, "lstrip": False,
         "rstrip": False, "normalized": False, "special": True}
        for s in SPECIALS
    ]
    dest = DATA / f"tokenizer/qwen_trimmed_{len(new_vocab)}.json"
    dest.write_text(json.dumps(out_spec))

    # 7. Mesure sur le test jamais vu, contre les deux autres options.
    test_text = (DATA / "corpus/py_split_test.txt").read_text(encoding="utf-8")
    n_bytes = len(test_text.encode("utf-8"))
    D_MODEL, LAYERS = 1280, 407_000_000

    cands = [
        ("qwen3 complet", src),
        (f"qwen élagué {len(new_vocab)}", dest),
        ("nano-py 32768", DATA / "tokenizer/nano_py_32768.json"),
    ]
    print(f"\n{'tokenizer':<24} {'vocab':>9} {'o/token':>9} {'tokens':>11} {'emb':>7} {'total':>8}")
    print("-" * 74)
    res = []
    for label, path in cands:
        if not path.exists():
            continue
        t = Tokenizer.from_file(str(path))
        ids = t.encode(test_text).ids
        v = t.get_vocab_size()
        bpt = n_bytes / len(ids)
        res.append({"label": label, "vocab": v, "bytes_per_token": bpt, "tokens": len(ids)})
        print(f"{label:<24} {v:>9,} {bpt:>9.3f} {len(ids):>11,} "
              f"{v * D_MODEL / 1e6:>6.0f}M {(v * D_MODEL + LAYERS) / 1e6:>7.0f}M")

    # 8. Vérification fonctionnelle : un aller-retour doit être exact, sinon le
    #    vocabulaire élagué est cassé et tout le reste ne vaut rien.
    t = Tokenizer.from_file(str(dest))
    sample = "def fib(n: int) -> int:\n    if n < 2:\n        return n\n    return fib(n-1) + fib(n-2)\n"
    rt = t.decode(t.encode(sample).ids)
    print(f"\naller-retour exact : {'OUI' if rt == sample else 'NON'}")
    if rt != sample:
        print(f"  attendu : {sample!r}\n  obtenu  : {rt!r}")
    big = test_text[:200_000]
    print(f"aller-retour sur 200k octets : {'OUI' if t.decode(t.encode(big).ids) == big else 'NON'}")

    (DATA / "tokenizer/trim_report.json").write_text(json.dumps(res, indent=2))


if __name__ == "__main__":
    main()
