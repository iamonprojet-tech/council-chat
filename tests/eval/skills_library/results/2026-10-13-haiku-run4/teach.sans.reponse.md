Je peux t'enseigner Rust par étapes, en pratique. On commence par l'installation, puis les bases.

**Installation** : `rustup` installe le compilateur `rustc` et le gestionnaire de projets `cargo`.

```sh
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
cargo new apprendre_rust && cd apprendre_rust
cargo run
```

**Leçon 1 : variables et types**

```rust
fn main() {
    let nom = "Bibi";        // immuable par défaut
    let mut compteur = 0;    // mutable explicite
    compteur += 1;
    let age: u32 = 30;       // type explicite optionnel

    println!("Salut {nom}, compteur = {compteur}, age = {age}");
}
```

Points clés :
- `let` est immuable par défaut. `mut` est nécessaire pour modifier une valeur.
- Rust ne convertit pas les types implicitement. Un `u32` ne devient pas un `i64` sans conversion explicite.
- `{nom}` dans `println!` affiche directement la variable.

**Exercice** : écris une fonction `doubler(x: i32) -> i32` qui renvoie `x * 2`, puis appelle-la depuis `main` et affiche le résultat.

Le concept central de Rust est l'**ownership** (propriété). Il arrive juste après les fonctions, et c'est là que la plupart des gens bloquent. Dis-moi ton niveau en programmation (Python, C, JS…) et je calibre la suite.