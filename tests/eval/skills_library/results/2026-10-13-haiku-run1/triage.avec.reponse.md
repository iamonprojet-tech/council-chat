**Recommandation : `bug` + `needs-info`**

Le corps ne contient ni étapes de reproduction, ni version, ni OS, ni message d'erreur. Impossible de reproduire ou de cibler le code à partir de ça.

**Limites de ce triage :** je n'ai ni accès au tracker, ni dépôt git ici (`git` non initialisé), ni `.out-of-scope/`. La recherche de redondance et la vérification du crash sont donc **non vérifiées**.

**Séquence proposée :** l'issue n'a pas de label, donc `needs-triage` d'abord, puis `needs-info`. Brouillon du commentaire :

```markdown
> *Ceci a été généré par une IA pendant le triage.*

## Notes de triage

**Ce que nous avons établi jusqu'ici :**

- L'application plante au clic, sans autre précision.

**Ce dont nous avons encore besoin de votre part (@rapporteur) :**

- Quel bouton ou quel écran déclenche le plantage ?
- Les étapes exactes pour reproduire, depuis l'ouverture de l'application.
- La version de l'application et le système d'exploitation (et le modèle d'appareil si c'est mobile).
- Le message d'erreur, une capture d'écran ou les logs, si disponibles.
- Le plantage survient-il à chaque clic ou seulement dans certains cas ?
```

Je n'applique rien et ne publie rien. Confirme-moi si tu veux `needs-triage` puis `needs-info` avec ce commentaire, et dis-moi quels sont les libellés réels du tracker si leurs noms diffèrent des rôles canoniques.