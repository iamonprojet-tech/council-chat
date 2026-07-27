"""Choisit la taille de vocabulaire sur données, pas sur intuition.

Contexte : la première mesure a réfuté l'idée qu'un BPE spécialisé comprime
mieux qu'un généraliste. Qwen3 (151 669 entrées) comprime mieux que nos 32k.
La taille de vocabulaire domine la spécialisation.

Mais la compression n'est pas l'objectif : à budget de paramètres fixe, un gros
vocabulaire vole de la capacité aux couches. Ce script mesure les deux faces et
tranche sur le seul critère qui compte : combien de paramètres restent aux
couches, et combien de tokens il faut traiter pour voir tout le corpus.

Deux questions distinctes, mesurées séparément :
  1. À vocabulaire ÉGAL, la spécialisation Python aide-t-elle ? (nano-151669 vs qwen)
  2. Quelle taille de vocabulaire maximise la capacité utile à 500M ?
"""

from __future__ import annotations

import json
import pathlib

from tokenizers import Tokenizer, decoders, models, pre_tokenizers, trainers

DATA = pathlib.Path("/home/ubuntu/nano-data")
SPECIALS = ["<|endoftext|>", "<|pad|>", "<|think|>", "<|/think|>", "<|fim_pre|>", "<|fim_mid|>", "<|fim_suf|>"]

# Cible ~500M paramètres, largeur fixée : on fait varier le vocabulaire et on
# regarde ce qu'il reste aux couches.
D_MODEL = 1280
N_LAYERS = 24
BUDGET = 500_000_000


def layer_params(d: int, n_layers: int) -> int:
    """Params des blocs transformer (GQA 20 q-heads / 4 kv-heads, SwiGLU 8/3·d)."""
    head_dim = d // 20
    attn = d * d + 2 * (d * 4 * head_dim) + d * d          # q, kv, o
    ffn_hidden = int(8 / 3 * d / 64) * 64                   # arrondi multiple de 64
    ffn = 3 * d * ffn_hidden                                # gate, up, down
    norms = 2 * d
    return n_layers * (attn + ffn + norms)


def train_vocab(train_file: pathlib.Path, vocab_size: int) -> Tokenizer:
    tok = Tokenizer(models.BPE(unk_token=None))
    tok.pre_tokenizer = pre_tokenizers.ByteLevel(add_prefix_space=False)
    tok.decoder = decoders.ByteLevel()
    tok.train([str(train_file)], trainers.BpeTrainer(
        vocab_size=vocab_size, special_tokens=SPECIALS, show_progress=False,
        initial_alphabet=pre_tokenizers.ByteLevel.alphabet(),
    ))
    return tok


def main() -> None:
    tr = DATA / "corpus/py_split_train.txt"
    te = DATA / "corpus/py_split_test.txt"
    test_text = te.read_text(encoding="utf-8")
    n_bytes = len(test_text.encode("utf-8"))
    corpus_bytes = len((DATA / "corpus/py_train.txt").read_bytes())

    qwen = Tokenizer.from_file(str(DATA / "tokenizer/qwen3_tokenizer.json"))
    qwen_v = qwen.get_vocab_size()
    qwen_tokens = len(qwen.encode(test_text).ids)

    rows = []
    # 151669 inclus pour la comparaison à vocabulaire ÉGAL avec Qwen.
    for v in [8192, 16384, 32768, 49152, 65536, 98304, qwen_v]:
        tok = train_vocab(tr, v)
        real_v = tok.get_vocab_size()
        ntok = len(tok.encode(test_text).ids)
        emb = real_v * D_MODEL                       # embeddings liés = comptés 1×
        layers = layer_params(D_MODEL, N_LAYERS)
        total = emb + layers
        rows.append({
            "vocab_demande": v,
            "vocab_reel": real_v,
            "bytes_per_token": n_bytes / ntok,
            "tokens_test": ntok,
            "vs_qwen_pct": (qwen_tokens / ntok - 1) * 100,
            "emb_params": emb,
            "emb_pct_budget": emb / BUDGET * 100,
            "layer_params": layers,
            "total_params": total,
            "corpus_tokens_est": int(corpus_bytes / (n_bytes / ntok)),
        })
        if real_v < v:
            print(f"  ! vocab {v} non atteint (corpus trop petit) -> {real_v}")

    print(f"\nRéférence Qwen3 : vocab {qwen_v:,}  |  "
          f"{n_bytes / qwen_tokens:.3f} o/tok  |  "
          f"embeddings {qwen_v * D_MODEL / 1e6:.0f}M = "
          f"{qwen_v * D_MODEL / BUDGET * 100:.0f}% du budget 500M")
    print(f"Couches (d={D_MODEL}, n={N_LAYERS}) : {layer_params(D_MODEL, N_LAYERS) / 1e6:.0f}M fixes\n")

    print(f"{'vocab':>8} {'o/token':>9} {'vs qwen':>9} {'emb':>8} {'%budget':>8} {'total':>8} {'corpus Mtok':>12}")
    print("-" * 72)
    for r in rows:
        print(f"{r['vocab_reel']:>8,} {r['bytes_per_token']:>9.3f} {r['vs_qwen_pct']:>8.1f}% "
              f"{r['emb_params'] / 1e6:>7.0f}M {r['emb_pct_budget']:>7.1f}% "
              f"{r['total_params'] / 1e6:>7.0f}M {r['corpus_tokens_est'] / 1e6:>11.1f}")

    (DATA / "tokenizer/vocab_sweep.json").write_text(json.dumps(rows, indent=2))
    print(f"\n-> {DATA / 'tokenizer/vocab_sweep.json'}")


if __name__ == "__main__":
    main()
