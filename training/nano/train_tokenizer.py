"""Entraîne un BPE byte-level spécialisé Python et mesure sa compression.

Le "turbo compressé" du cahier des charges se joue ici : un tokenizer entraîné
uniquement sur la distribution cible encode le même code en moins de tokens
qu'un tokenizer généraliste. Moins de tokens = plus de code par fenêtre de
contexte ET moins de FLOPs par ligne, à modèle constant.

Critère vérifiable : octets/token sur un split de test jamais vu, comparé au
tokenizer de Qwen3-0.6B (généraliste, 151k de vocabulaire).

Usage : python train_tokenizer.py [--vocab 16384 32768] [--corpus PATH]
"""

from __future__ import annotations

import argparse
import json
import pathlib
import time

from tokenizers import Tokenizer, decoders, models, pre_tokenizers, trainers

DATA = pathlib.Path("/home/ubuntu/nano-data")
DOC_SEP = "\n<|endoftext|>\n"
SPECIALS = ["<|endoftext|>", "<|pad|>", "<|think|>", "<|/think|>", "<|fim_pre|>", "<|fim_mid|>", "<|fim_suf|>"]


def split_corpus(corpus: pathlib.Path, test_frac: float = 0.05) -> tuple[pathlib.Path, pathlib.Path]:
    """Découpe par document pour que le test ne partage aucun fichier avec le train."""
    docs = corpus.read_text(encoding="utf-8").split(DOC_SEP)
    docs = [d for d in docs if d.strip()]
    n_test = max(1, int(len(docs) * test_frac))
    # Prise déterministe 1 doc sur k, pour couvrir toute la diversité du corpus.
    k = len(docs) // n_test
    test = [d for i, d in enumerate(docs) if i % k == 0][:n_test]
    train = [d for i, d in enumerate(docs) if i % k != 0]
    tr = DATA / "corpus/py_split_train.txt"
    te = DATA / "corpus/py_split_test.txt"
    tr.write_text(DOC_SEP.join(train), encoding="utf-8")
    te.write_text(DOC_SEP.join(test), encoding="utf-8")
    print(f"docs total={len(docs)}  train={len(train)}  test={len(test)}")
    return tr, te


def train(train_file: pathlib.Path, vocab_size: int) -> Tokenizer:
    tok = Tokenizer(models.BPE(unk_token=None))
    # ByteLevel sans add_prefix_space : aucun OOV possible, et on garde
    # l'indentation Python intacte (elle porte la syntaxe, la perdre coûte cher).
    tok.pre_tokenizer = pre_tokenizers.ByteLevel(add_prefix_space=False)
    tok.decoder = decoders.ByteLevel()
    trainer = trainers.BpeTrainer(
        vocab_size=vocab_size,
        special_tokens=SPECIALS,
        show_progress=False,
        initial_alphabet=pre_tokenizers.ByteLevel.alphabet(),
    )
    t0 = time.time()
    tok.train([str(train_file)], trainer)
    print(f"  vocab={vocab_size} entraîné en {time.time() - t0:.1f}s "
          f"(taille réelle {tok.get_vocab_size()})")
    return tok


def measure(tok: Tokenizer, text: str, label: str) -> dict:
    t0 = time.time()
    n_tokens = len(tok.encode(text).ids)
    dt = time.time() - t0
    n_bytes = len(text.encode("utf-8"))
    return {
        "label": label,
        "vocab": tok.get_vocab_size(),
        "bytes_per_token": n_bytes / n_tokens,
        "tokens": n_tokens,
        "encode_s": dt,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--corpus", default=str(DATA / "corpus/py_train.txt"))
    ap.add_argument("--vocab", type=int, nargs="+", default=[16384, 32768])
    args = ap.parse_args()

    tr, te = split_corpus(pathlib.Path(args.corpus))
    test_text = te.read_text(encoding="utf-8")
    print(f"test : {len(test_text.encode()):,} octets\n")

    rows = []
    for v in args.vocab:
        tok = train(tr, v)
        out = DATA / f"tokenizer/nano_py_{v}.json"
        tok.save(str(out))
        rows.append(measure(tok, test_text, f"nano-py-{v}"))

    # Référence généraliste : le tokenizer de Qwen3-0.6B, s'il a été téléchargé.
    qwen = DATA / "tokenizer/qwen3_tokenizer.json"
    if qwen.exists():
        rows.append(measure(Tokenizer.from_file(str(qwen)), test_text, "qwen3-0.6B"))

    base = next((r for r in rows if r["label"] == "qwen3-0.6B"), None)
    print(f"\n{'tokenizer':<16} {'vocab':>8} {'octets/token':>13} {'tokens test':>13} {'gain':>8}")
    print("-" * 64)
    for r in sorted(rows, key=lambda x: -x["bytes_per_token"]):
        gain = ""
        if base and r["label"] != "qwen3-0.6B":
            gain = f"{(base['tokens'] / r['tokens'] - 1) * 100:+.1f}%"
        print(f"{r['label']:<16} {r['vocab']:>8} {r['bytes_per_token']:>13.3f} "
              f"{r['tokens']:>13,} {gain:>8}")

    (DATA / "tokenizer/compression_report.json").write_text(json.dumps(rows, indent=2))
    print(f"\nrapport -> {DATA / 'tokenizer/compression_report.json'}")


if __name__ == "__main__":
    main()
