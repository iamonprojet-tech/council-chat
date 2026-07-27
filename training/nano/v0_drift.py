"""Dérive paramétrique d'un bras par rapport au checkpoint de départ.

Motif (relecture codex, point 2) : le bras CONTROL n'est pas une simple exposition au
format, c'est un entraînement sur étiquettes contradictoires. S'il s'éloigne beaucoup
plus du checkpoint initial que le bras EXEC, l'écart mesuré sur CRUXEval-O peut être de
l'oubli catastrophique et non de la sémantique d'exécution. On veut donc voir des dérives
COMPARABLES entre les deux bras.
"""

from __future__ import annotations

import argparse
import collections

import torch
from transformers import AutoModelForCausalLM


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--arms", nargs="+", required=True, help="nom=chemin")
    args = ap.parse_args()

    base = dict(AutoModelForCausalLM.from_pretrained(
        args.base, dtype=torch.float32).named_parameters())

    print(f"{'bras':14s} {'|dW|/|W| global':>16s} {'cos(W,W0)':>10s} "
          f"{'% poids inchanges':>18s} {'|dW|/|W| max couche':>20s}")
    for spec in args.arms:
        name, path = spec.split("=", 1)
        arm = dict(AutoModelForCausalLM.from_pretrained(
            path, dtype=torch.float32).named_parameters())
        num = den = dot = n0 = ntot = 0.0
        par_couche = collections.defaultdict(float)
        for k, w0 in base.items():
            w = arm[k]
            d = (w - w0).double()
            num += (d * d).sum().item()
            den += (w0.double() ** 2).sum().item()
            dot += (w.double() * w0.double()).sum().item()
            n0 += (d == 0).sum().item()
            ntot += d.numel()
            bloc = k.split(".")[2] if k.startswith("model.layers.") else k.split(".")[0]
            r = (d * d).sum().item() ** 0.5 / max((w0.double() ** 2).sum().item() ** 0.5, 1e-12)
            par_couche[bloc] = max(par_couche[bloc], r)
        nw = sum((w.double() ** 2).sum().item() for w in arm.values()) ** 0.5
        cos = dot / (nw * den ** 0.5)
        pire = max(par_couche.items(), key=lambda kv: kv[1])
        print(f"{name:14s} {num ** 0.5 / den ** 0.5:16.6f} {cos:10.6f} "
              f"{100 * n0 / ntot:17.2f}% {pire[0] + ' ' + format(pire[1], '.4f'):>20s}")


if __name__ == "__main__":
    main()
