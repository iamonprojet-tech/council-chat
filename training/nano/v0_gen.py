"""Générateur minimal de traces d'exécution — micro-test VERROU 0 uniquement.

Trois modes, un seul fichier :
  génération    : --n 24000 --out exec.jsonl --seed 0
  bras contrôle : --make-control exec.jsonl --out control.jsonl --seed 1234
  vérification  : --verify exec.jsonl

Ce qui compte ici c'est que le corpus soit VRAI : chaque cible est produite par
l'exécution réelle du programme sous sys.settrace. `--verify` en re-contrôle
TROIS aspects par un chemin indépendant (retour ré-exécuté depuis le texte de
l'appel, lignes citées atteignables, noms cités locaux) ; la SÉQUENCE des pas et
l'attribution des changements, elles, ne sont rejouées que par le même traceur —
non contrôlées indépendamment ici.

Une seule frame est tracée, celle du plus haut niveau : un appel récursif reste
une boîte noire dont le résultat apparaît comme un changement de variable locale.
Sinon la cible contiendrait des pas dont la valeur annoncée ne devient connue
qu'après les pas suivants, ce qui rend l'objectif d'apprentissage incohérent.
"""

from __future__ import annotations

import argparse
import ast
import collections
import dis
import json
import pathlib
import random
import re
import sys

MAX_STEPS = 60          # cap dur de pas exécutés
MAX_TOKENS = 500        # cap sur la cible, estimé à 4 caractères par token
VAL_TRUNC = 60          # troncature des repr(), en caractères
BODY_MIN, BODY_MAX = 3, 20

PROMPT_TMPL = (
    "Trace the execution of this Python program.\n"
    "\n"
    "```python\n"
    "{code}\n"
    "```\n"
    "\n"
    "Call: {call}\n"
    "\n"
    'Output one line per executed step, in order: "L<line>" followed by any variable '
    'that changed, as "<name>=<value>". End with "=> <return value>".'
)

STEP_RE = re.compile(r"^L(\d+)((?: [A-Za-z_]\w*=.*)?)$")
VAR_RE = re.compile(r" ([A-Za-z_]\w*)=")


class TooLong(Exception):
    """Levée depuis la fonction de trace pour couper une boucle infinie."""


# --------------------------------------------------------------------------- trace

def trace(code: str, args: tuple) -> tuple[list, object]:
    """Exécute f(*args) sous settrace et rend ([(ligne, {nom: repr}), ...], retour).

    Le diff est calculé sur les repr() : c'est le seul moyen de voir une mutation
    en place (a.append(...) ne change ni l'identité ni la référence stockée).
    """
    ns: dict = {}
    # `code` ne vient QUE de la grammaire de ce fichier (gabarits f-string à trous fermés :
    # noms tirés dans des listes littérales, constantes dans des range()). Aucune entrée
    # externe n'atteint ce point. C'est aussi le seul moyen d'obtenir une trace réelle :
    # tout l'objet du fichier est d'exécuter ces programmes.
    exec(compile(code, "<gen>", "exec"), ns)  # nosemgrep: python.lang.security.audit.exec-detected.exec-detected
    fn = ns["f"]

    steps: list = []
    st: dict = {"frame": None, "snap": None, "idx": None}

    def shot(frame):
        return {k: repr(v) for k, v in frame.f_locals.items()}

    def flush(frame):
        cur = shot(frame)
        if st["idx"] is not None:
            prev = st["snap"]
            steps[st["idx"]][1] = {k: v for k, v in cur.items() if prev.get(k) != v}
        st["snap"] = cur

    def local(frame, event, arg):
        if event == "line":
            flush(frame)
            if len(steps) >= MAX_STEPS:
                raise TooLong
            steps.append([frame.f_lineno, {}])
            st["idx"] = len(steps) - 1
        elif event == "return":
            flush(frame)
        return local

    def glob(frame, event, arg):
        if event == "call" and st["frame"] is None:
            st["frame"] = frame
            st["snap"] = shot(frame)
            return local
        return None

    sys.settrace(glob)
    try:
        ret = fn(*args)
    finally:
        sys.settrace(None)
    return steps, ret


def render(steps: list, ret) -> str:
    lines = []
    for line, changed in steps:
        lines.append(f"L{line}" + "".join(f" {k}={changed[k][:VAL_TRUNC]}"
                                          for k in sorted(changed)))
    lines.append(f"=> {repr(ret)[:VAL_TRUNC]}")
    return "\n".join(lines)


# --------------------------------------------------------------------------- grammaire

def rlist(rng, n, lo=-5, hi=9):
    return [rng.randint(lo, hi) for _ in range(n)]


def rword(rng, n):
    return "".join(rng.choice("abcdeiloprstu") for _ in range(n))


def fam_boucle_simple(rng):
    v, acc = rng.choice("xivc"), rng.choice(["s", "t", "acc", "total"])
    stmt = f"{acc} = {acc} {rng.choice('+-')} {v} * {rng.randint(2, 5)}"
    guard = rng.choice([None, f"if {v} > {rng.randint(-2, 4)}:", f"if {v} % 2 == 0:"])
    inner = f"        {guard}\n            {stmt}" if guard else f"        {stmt}"
    tail = rng.choice([f"return {acc}", f"return {acc} * {rng.randint(2, 3)}",
                       f"return {acc} - {rng.randint(1, 5)}"])
    code = (f"def f(xs):\n"
            f"    {acc} = {rng.randint(0, 3)}\n"
            f"    for {v} in xs:\n"
            f"{inner}\n"
            f"    {tail}")
    return code, (rlist(rng, rng.randint(3, 6)),)


def fam_boucles_imbriquees(rng):
    a, b, acc = rng.choice("aixp"), rng.choice("bjyq"), rng.choice(["t", "acc", "s", "tot"])
    stmt = f"{acc} = {acc} {rng.choice('+-')} {a} {rng.choice('*+-')} {b}"
    guard = rng.choice([None, f"if {b} > {rng.randint(-2, 4)}:", f"if {a} != {b}:"])
    inner = f"            {guard}\n                {stmt}" if guard else f"            {stmt}"
    code = (f"def f(xs, ys):\n"
            f"    {acc} = {rng.randint(0, 3)}\n"
            f"    for {a} in xs:\n"
            f"        for {b} in ys:\n"
            f"{inner}\n"
            f"    return {acc}")
    return code, (rlist(rng, rng.randint(2, 3)), rlist(rng, rng.randint(2, 3)))


def fam_conditionnelle(rng):
    r = rng.choice(["r", "out", "v"])
    c1 = rng.choice([">", ">=", "<"])
    e1 = rng.choice(["n - m", "n + m", "n * 2"])
    e3 = rng.choice(["m - n", "m + n", "m * 2"])
    code = (f"def f(n, m):\n"
            f"    if n {c1} m:\n"
            f"        {r} = {e1}\n"
            f"    elif n == m:\n"
            f"        {r} = {rng.randint(0, 3)}\n"
            f"    else:\n"
            f"        {r} = {e3}\n"
            f"    return {r} {rng.choice('*+')} {rng.randint(2, 4)}")
    return code, (rng.randint(0, 25), rng.randint(0, 25))


def fam_liste_ops(rng):
    v, out = rng.choice("xiv"), rng.choice(["ys", "keep", "res"])
    push = rng.choice([f"{out}.append({v} * {rng.randint(2, 4)})",
                       f"{out}.append({v} + {rng.randint(1, 6)})",
                       f"{out}.insert(0, {v})"])
    fin = rng.choice([f"    {out}.sort()", f"    {out}.reverse()",
                      f"    {out} = {out}[:{rng.randint(2, 4)}]"])
    code = (f"def f(xs):\n"
            f"    {out} = []\n"
            f"    for {v} in xs:\n"
            f"        if {v} {rng.choice(['>', '<', '>=' ])} {rng.randint(0, 5)}:\n"
            f"            {push}\n"
            f"{fin}\n"
            f"    return {out}")
    return code, (rlist(rng, rng.randint(3, 5)),)


def fam_chaine_ops(rng):
    c, out = rng.choice(["ch", "c", "k"]), rng.choice(["out", "res", "acc"])
    hit = rng.choice([f"{out} = {out} + {c}.upper()", f"{out} = {c}.upper() + {out}",
                      f"{out} = {out} + {c} + {c}"])
    miss = rng.choice([f"{out} = {c} + {out}", f"{out} = {out} + {c}",
                       f"{out} = {out} + \"-\""])
    code = (f"def f(s):\n"
            f"    {out} = \"\"\n"
            f"    for {c} in s:\n"
            f"        if {c} in \"{rng.choice(['aeiou', 'rst', 'abc', 'lpt', 'eio'])}\":\n"
            f"            {hit}\n"
            f"        else:\n"
            f"            {miss}\n"
            f"    return {out}{rng.choice(['', '[::-1]', '.strip(\"-\")'])}")
    return code, (rword(rng, rng.randint(4, 7)),)


def fam_dict_ops(rng):
    v, d = rng.choice("xiv"), rng.choice(["d", "cnt", "seen"])
    key = rng.choice([v, f"{v} % {rng.randint(2, 4)}", f"{v} * 2"])
    code = (f"def f(xs):\n"
            f"    {d} = {{}}\n"
            f"    for {v} in xs:\n"
            f"        {d}[{key}] = {d}.get({key}, 0) + {rng.randint(1, 3)}\n"
            f"    return {rng.choice([d, f'sorted({d}.items())', f'len({d})', f'max({d})'])}")
    return code, (rlist(rng, rng.randint(3, 6), 0, 4),)


def fam_accumulateur(rng):
    # n et m sont des arguments (et pas des constantes) pour que l'espace des
    # programmes distincts reste très au-dessus des 24 000 exemples visés.
    i, acc = rng.choice("ijk"), rng.choice(["total", "s", "acc"])
    code = (f"def f(n, m):\n"
            f"    {acc} = {rng.randint(0, 9)}\n"
            f"    {i} = {rng.randint(0, 2)}\n"
            f"    while {i} {rng.choice(['<=', '<'])} n:\n"
            f"        {acc} = {acc} {rng.choice('+-')} {i} {rng.choice(['*', '+'])} m\n"
            f"        {i} = {i} + {rng.randint(1, 2)}\n"
            f"    return {acc}")
    return code, (rng.randint(3, 10), rng.randint(2, 12))


def fam_indexation_tranche(rng):
    a, b, c = rng.choice(["a", "head", "p"]), rng.choice(["b", "tail", "q"]), \
        rng.choice(["c", "z", "r"])
    comb = rng.choice([f"{b} + {a}", f"{a} + {b}", f"{b} + {a} + {a}"])
    extra = rng.choice([None, f"    {c} = {c}[::-1]", f"    {c} = {c}[1:]"])
    code = (f"def f(xs, k):\n"
            f"    {a} = xs[:k]\n"
            f"    {b} = xs[k:]\n"
            f"    {c} = {comb}\n"
            + (f"{extra}\n" if extra else "")
            + f"    return {c}[{rng.choice(['-1', '0', '1', '-2'])}]")
    return code, (rlist(rng, rng.randint(4, 7)), rng.randint(1, 3))


def fam_mutation_copie(rng):
    a, b = rng.choice(["a", "same", "u"]), rng.choice(["b", "copy", "w"])
    mut = rng.choice([f"{a}.append({rng.randint(0, 9)})", f"{a}.insert(0, {rng.randint(0, 9)})",
                      f"{a}.sort()"])
    oth = rng.choice([f"{b}.pop({rng.choice(['0', '-1'])})", f"{b}.reverse()",
                      f"{b}.append({rng.randint(0, 9)})"])
    code = (f"def f(xs):\n"
            f"    {a} = xs\n"
            f"    {b} = list(xs)\n"
            f"    {mut}\n"
            f"    {oth}\n"
            f"    return (len(xs), {b})")
    return code, (rlist(rng, rng.randint(3, 6)),)


def fam_recursion_simple(rng):
    h, r = rng.choice(["h", "head", "e"]), rng.choice(["r", "rest", "sub"])
    # cas de base >= 1 : avec 0 et l'opérateur *, un quart des cibles valaient
    # "=> 0" quel que soit l'argument, donc devinables sans rien exécuter.
    code = (f"def f(xs):\n"
            f"    if len(xs) {rng.choice(['<= 1', '== 0', '<= 2'])}:\n"
            f"        return {rng.randint(1, 4)}\n"
            f"    {h} = xs[{rng.choice(['0', '-1'])}]\n"
            f"    {r} = f(xs[{rng.choice(['1:', ':-1'])}])\n"
            f"    return {h} {rng.choice('+*-')} {r}")
    return code, (rlist(rng, rng.randint(2, 5)),)


def fam_composition_2etapes(rng):
    v, w = rng.choice("xiv"), rng.choice("yjw")
    ys, acc = rng.choice(["ys", "tmp", "mid"]), rng.choice(["t", "total", "g"])
    code = (f"def f(xs):\n"
            f"    {ys} = []\n"
            f"    for {v} in xs:\n"
            f"        {ys}.append({v} {rng.choice('*+-')} {rng.randint(2, 4)})\n"
            f"    {acc} = {rng.randint(0, 2)}\n"
            f"    for {w} in {ys}:\n"
            f"        {acc} = {acc} {rng.choice('+-')} {w}\n"
            f"    return {acc}")
    return code, (rlist(rng, rng.randint(3, 5)),)


def fam_chaine_methodes(rng):
    """Méthodes de str. Mesuré : le vocabulaire d'opérations du générateur était
    STRICTEMENT INCLUS dans celui de CRUXEval (14 contre 95), ce qui rendrait un
    échec de transfert ininterprétable. Cette famille et les deux suivantes couvrent
    les opérations nommées les plus fréquentes du benchmark."""
    t, out = rng.choice(["t", "u"]), rng.choice(["out", "res", "w"])
    mid = rng.choice([
        f'{out} = {t}.replace("{rng.choice("aeiou")}", "{rng.choice("xyz")}")',
        f'{out} = "{rng.choice(["-", ",", ""])}".join({t}.split("{rng.choice("aeiou")}"))',
        f'{out} = {t}.upper()',
        f'{out} = {t}[::-1].lower()',
    ])
    fin = rng.choice([
        f'return {out} + str(len({out}))',
        f'return ({out}.count("{rng.choice("aeiou")}"), {out})',
        f'return ({out}.find("{rng.choice("rst")}"), {out}[:3])',
        f'return ({out}.startswith("{rng.choice("abcdelo")}"), {out})',
        f'return ({out}.endswith("{rng.choice("abcdelo")}"), len({out}))',
    ])
    code = (f"def f(s):\n"
            f"    {t} = s.strip()\n"
            f"    {mid}\n"
            f"    {out} = {out} + \"{rng.choice(['', 'z', '-'])}\"\n"
            f"    {fin}")
    return code, (rword(rng, rng.randint(4, 8)),)


def fam_range_enumerate(rng):
    """Itération indexée : range/len/enumerate. Absent des familles d'origine alors
    que `range` et `enumerate` sont dans le haut du vocabulaire de CRUXEval."""
    i, out = rng.choice("ijk"), rng.choice(["out", "ys", "acc"])
    head, item = rng.choice([
        (f"for {i} in range(len(xs)):", f"xs[{i}]"),
        (f"for {i} in range({rng.randint(1, 3)}, len(xs)):", f"xs[{i}]"),
        (f"for {i}, v in enumerate(xs):", "v"),
    ])
    body = rng.choice([
        f"{out}.append({item} {rng.choice('*+')} {i})",
        f"{out}.append(abs({item} - {i}))",
        f"{out}.append(str({item}) + str({i}))",
    ])
    fin = rng.choice([f"return {out}", f"return ({out}, len({out}))",
                      f"return {out}[{rng.choice(['-1', '0'])}]"])
    code = (f"def f(xs):\n"
            f"    {out} = []\n"
            f"    {head}\n"
            f"        if {i} != {rng.randint(0, 3)}:\n"
            f"            {body}\n"
            f"    {fin}")
    return code, (rlist(rng, rng.randint(3, 6)),)


def fam_liste_methodes(rng):
    """remove/extend/index/count/copy/sorted/sum/min/max — le reste du vocabulaire
    fréquent de CRUXEval. `k` est tiré DANS la liste pour que remove/index n'échouent pas."""
    ys = rng.choice(["ys", "cp", "z"])
    mid = rng.choice([
        f"{ys}.remove(k)",
        f"{ys}.extend([k, {rng.randint(0, 5)}])",
        f"{ys}.insert({rng.choice(['0', '1'])}, k * 2)",
    ])
    fin = rng.choice([
        f"return ({ys}.count(k), {ys})",
        f"return ({len_or(rng)}({ys}), sorted(set({ys})))",
        f"return (sum({ys}), {ys}[:{rng.randint(2, 3)}])",
        f"return ({ys}.index({ys}[-1]), {ys})",
    ])
    code = (f"def f(xs, k):\n"
            f"    {ys} = list(xs)\n"
            f"    {mid}\n"
            f"    {ys} = {ys} + [{rng.randint(0, 4)}]\n"
            f"    {fin}")
    xs = rlist(rng, rng.randint(3, 6), 0, 6)
    return code, (xs, rng.choice(xs))


def len_or(rng):
    return rng.choice(["len", "min", "max", "sum"])


FAMILIES = [
    ("chaine_methodes", fam_chaine_methodes),
    ("range_enumerate", fam_range_enumerate),
    ("liste_methodes", fam_liste_methodes),
    ("boucle_simple", fam_boucle_simple),
    ("boucles_imbriquees", fam_boucles_imbriquees),
    ("conditionnelle", fam_conditionnelle),
    ("liste_ops", fam_liste_ops),
    ("chaine_ops", fam_chaine_ops),
    ("dict_ops", fam_dict_ops),
    ("accumulateur", fam_accumulateur),
    ("indexation_tranche", fam_indexation_tranche),
    ("mutation_copie", fam_mutation_copie),
    ("recursion_simple", fam_recursion_simple),
    ("composition_2etapes", fam_composition_2etapes),
]


# --------------------------------------------------------------------------- génération

def draw(rng, maker, seen: set):
    """Un tirage : rend l'exemple, ou None (rejeté). Ne lève jamais."""
    code, args = maker(rng)
    call = "f(" + ", ".join(repr(a) for a in args) + ")"
    if (code, call) in seen:
        return None
    body = [ln for ln in code.split("\n")[1:] if ln.strip()]
    if not BODY_MIN <= len(body) <= BODY_MAX:
        return None
    try:
        steps, ret = trace(code, args)
    except Exception:
        return None
    target = render(steps, ret)
    if len(target) / 4 > MAX_TOKENS:
        return None
    seen.add((code, call))
    return {"code": code, "call": call,
            "prompt": PROMPT_TMPL.format(code=code, call=call),
            "target": target, "n_steps": len(steps)}


def generate(n: int, out: pathlib.Path, seed: int) -> None:
    rng = random.Random(seed)
    seen: set = set()
    rejects = 0
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w") as w:
        for i in range(n):
            name, maker = FAMILIES[i % len(FAMILIES)]
            ex = None
            for _ in range(400):
                ex = draw(rng, maker, seen)
                if ex is not None:
                    break
                rejects += 1
            if ex is None:
                sys.exit(f"[abandon] famille {name} épuisée après 400 tirages (i={i})")
            ex = {"id": f"e{i:06d}", "family": name, **ex}
            w.write(json.dumps(ex) + "\n")
    print(f"[gen] {n} exemples -> {out} | rejets={rejects} | seed={seed}")


# --------------------------------------------------------------------------- contrôle

def make_control(src: pathlib.Path, out: pathlib.Path, seed: int) -> None:
    rows = [json.loads(l) for l in src.open()]
    tgt = [r["target"] for r in rows]
    order = sorted(range(len(rows)), key=lambda i: (len(tgt[i]), i))

    rng = random.Random(seed)
    perm = list(range(len(rows)))          # perm[i] = index du donneur de la cible de i
    for q in range(5):                     # quintiles de longueur de cible
        strate = order[q * len(order) // 5:(q + 1) * len(order) // 5]
        donneurs = list(strate)
        rng.shuffle(donneurs)
        for k, i in enumerate(strate):     # réparation des points fixes par échange
            if tgt[donneurs[k]] == tgt[i]:
                j = (k + 1) % len(donneurs)
                donneurs[k], donneurs[j] = donneurs[j], donneurs[k]
        for k, i in enumerate(strate):
            perm[i] = donneurs[k]

    new = [tgt[perm[i]] for i in range(len(rows))]
    assert sorted(new) == sorted(tgt), "le multiset des cibles a changé"
    fixes = sum(1 for i in range(len(rows)) if new[i] == tgt[i])

    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w") as w:
        for i, r in enumerate(rows):
            r["target"] = new[i]
            r["n_steps"] = new[i].count("\n")
            r["target_from"] = rows[perm[i]]["id"]
            w.write(json.dumps(r) + "\n")
    print(f"[control] {len(rows)} exemples -> {out} | seed={seed}\n"
          f"  caracteres de cible : source={sum(map(len, tgt))} controle={sum(map(len, new))}\n"
          f"  cibles conservees (points fixes residuels) : {fixes}")


# --------------------------------------------------------------------------- vérification

def call_args(call: str) -> tuple:
    """Relit les arguments depuis le TEXTE de l'appel. Rappelée avant chaque
    exécution : la famille mutation_copie modifie ses arguments en place, les
    réutiliser fausserait le contrôle suivant."""
    node = ast.parse(call, mode="eval").body
    return tuple(ast.literal_eval(a) for a in node.args)


def reachable_lines(co) -> set:
    lines = {ln for _, ln in dis.findlinestarts(co) if ln is not None}
    for c in co.co_consts:
        if hasattr(c, "co_code"):
            lines |= reachable_lines(c)
    return lines


def verify(path: pathlib.Path) -> None:
    """Contrôle indépendant : ne retrace RIEN, re-parse la cible textuelle.

    - retour : les arguments sont relus depuis le texte de `call` (literal_eval),
      la fonction est rappelée, et repr() tronqué doit égaler ce qui suit "=> ".
    - lignes : chaque L<n> cité doit être une ligne du bloc affiché ET une ligne
      où le bytecode peut démarrer (dis.findlinestarts), donc atteignable.
    - noms   : chaque variable citée doit être une locale de la fonction.
    Le dernier compteur (trace) rejoue le traceur du générateur : NON indépendant,
    il ne prouve que la non-corruption du fichier.
    """
    rows = [json.loads(l) for l in path.open()]
    ok = collections.Counter()
    for r in rows:
        ns: dict = {}
        # Ici le code vient d'un FICHIER, donc d'une entrée externe si on pointe `--verify`
        # sur un corpus qu'on n'a pas produit soi-même. Aucune sandbox : `--verify` n'est
        # légitime que sur un corpus issu de `--n` de ce même fichier. Ne pas l'utiliser
        # pour inspecter un jsonl reçu d'ailleurs.
        exec(compile(r["code"], "<v>", "exec"), ns)  # nosemgrep: python.lang.security.audit.exec-detected.exec-detected
        fn = ns["f"]

        *steps, last = r["target"].split("\n")
        ok["retour"] += last == f"=> {repr(fn(*call_args(r['call'])))[:VAL_TRUNC]}"

        n_lines = len(r["code"].split("\n"))
        good = reachable_lines(fn.__code__)
        parsed = [STEP_RE.match(s) for s in steps]
        ok["lignes"] += all(m and 1 <= int(m.group(1)) <= n_lines
                            and int(m.group(1)) in good for m in parsed)
        ok["noms"] += all(m and all(v in fn.__code__.co_varnames
                                    for v in VAR_RE.findall(m.group(2))) for m in parsed)
        ok["pas"] += r["n_steps"] == len(steps)
        ok["prompt"] += r["prompt"] == PROMPT_TMPL.format(code=r["code"], call=r["call"])
        s, ret = trace(r["code"], call_args(r["call"]))
        ok["trace (non independant)"] += render(s, ret) == r["target"]

    n = len(rows)
    print(f"[verify] {path} | {n} exemples")
    for k in ["retour", "lignes", "noms", "pas", "prompt", "trace (non independant)"]:
        print(f"  {k:26s} {ok[k]}/{n}  {100 * ok[k] / n:.1f}%")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=24000)
    ap.add_argument("--out")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--make-control", help="fichier exec.jsonl source du bras de contrôle")
    ap.add_argument("--verify", help="fichier jsonl à re-vérifier")
    args = ap.parse_args()

    if args.verify:
        verify(pathlib.Path(args.verify))
    elif args.make_control:
        make_control(pathlib.Path(args.make_control), pathlib.Path(args.out), args.seed)
    else:
        generate(args.n, pathlib.Path(args.out), args.seed)


if __name__ == "__main__":
    main()
