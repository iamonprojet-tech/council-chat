# Leçon 1 : bases de Rust

**Installation :** va sur https://rustup.rs, télécharge `rustup-init` et exécute-le. Vérifie ensuite avec `cargo --version`.

**Premier programme :**

```bash
cargo new bonjour
cd bonjour
cargo run
```

`cargo` crée le projet, compile et lance le programme. Le code est dans `src/main.rs` :

```rust
fn main() {
    println!("Bonjour, Rust !");
}
```

**Variables :** elles sont immuables par défaut.

```rust
fn main() {
    let x = 5;
    // x = 6; // erreur de compilation : x est immuable
    let mut y = 10;
    y += 1;

    let x = x * 2; // shadowing : on redéclare x, ce n'est pas une mutation
    println!("x = {x}, y = {y}");
}
```

**Types de base :** `i32` (entier signé par défaut), `u64`, `f64`, `bool`, `char`, `&str` (texte emprunté) et `String` (texte possédé).

**Exercice :** écris un programme qui :
1. déclare un `mut` compteur à 0,
2. l'incrémente trois fois,
3. affiche sa valeur finale avec `println!`.

Envoie-moi ton code (ou l'erreur du compilateur si ça casse), et on passe à la leçon 2 : ownership et emprunts, le cœur de Rust.