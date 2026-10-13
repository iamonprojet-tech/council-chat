Voici un parcours court, avec une première leçon à faire tout de suite.

**Installation (macOS)**
```
brew install rustup
rustup-init
cargo --version
```
`cargo` est le gestionnaire de projets et de dépendances. Crée un projet avec `cargo new apprentissage && cd apprentissage`, puis lance `cargo run`.

**Plan**
1. Variables, types, fonctions, contrôle de flux
2. Ownership et borrowing (le cœur de Rust, là où on bloque le plus)
3. Structs, enums, `match`
4. `Option` et `Result` au lieu de `null` et des exceptions
5. Traits, itérateurs, collections
6. Gestion d'erreurs et petit projet

**Leçon 1 : variables et types**

Dans `src/main.rs` :
```rust
fn main() {
    let nom = "Bibi";          // immuable par défaut
    let mut compteur = 0;      // mut = modifiable
    compteur += 1;

    let age: u32 = 30;         // type explicite optionnel
    println!("Salut {nom}, compteur = {compteur}, age = {age}");
}
```

Points clés :
- `let` est immuable par défaut. Il faut `mut` pour modifier une valeur.
- Rust inférer les types, mais on peut les écrire explicitement.
- `{nom}` dans `println!` affiche la variable directement.

**Exercice**
Écris une fonction `fn carre(x: i32) -> i32` qui renvoie le carré de `x`, puis affiche `carre(7)`. Essaie ensuite de modifier une variable sans `mut` et lis le message d'erreur du compilateur : il est souvent très précis.

Envoie-moi ta réponse ou ton erreur de compilation, et on passe à la leçon 2 (ownership).