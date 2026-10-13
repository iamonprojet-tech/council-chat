Voici un parcours en étapes, avec la première leçon.

**Feuille de route**
1. Bases : variables, types, fonctions, contrôle de flux
2. Ownership, borrowing, lifetimes (le cœur de Rust)
3. Structs, enums, `match`, `Option` et `Result`
4. Collections, itérateurs, gestion d'erreurs
5. Traits, génériques, modules, crates
6. Projet concret, par exemple un CLI

**Leçon 1 : installation et premier programme**

Installe Rust via rustup depuis rust-lang.org, puis vérifie :

```bash
cargo --version
```

Crée un projet :

```bash
cargo new bases
cd bases
cargo run
```

Dans `src/main.rs` :

```rust
fn main() {
    let nom = "Bibi";          // immuable par défaut
    let mut compteur = 0;      // mutable avec mut
    compteur += 1;

    let age: u32 = 30;         // type explicite (optionnel, souvent inféré)

    println!("Salut {nom}, compteur = {compteur}, age = {age}");
}
```

Points clés :
- `let` est immuable par défaut. `mut` autorise la modification.
- `println!` avec `!` est une macro, pas une fonction.
- Rust ne convertit pas les types implicitement : `u32 + i64` ne compile pas.

**Exercice**
Écris une fonction `carre(n: i32) -> i32` qui retourne le carré de `n`, puis affiche `carre(7)`.

Dès que tu as un résultat (ou une erreur du compilateur), colle-le ici et on passe à la leçon 2 : l'ownership, qui est la partie la plus déroutante et la plus importante.