---
name: handoff
description: "Condenser la conversation en cours en un document de passation qu'un autre agent pourra reprendre. Invocation manuelle : $handoff, suivi éventuellement de l'objet de la prochaine session."
license: MIT
metadata:
  pack: general
  source: https://github.com/mattpocock/skills
  source_path: skills/productivity/handoff/SKILL.md
  source_commit: 49dd158d1076134a641b33efb035946536778336
  author: Matt Pocock
  copyright: Copyright (c) 2026 Matt Pocock
  license: MIT (voir THIRD_PARTY_NOTICES.md)
  adaptation: "traduction française ; outil Skill remplacé par l'invocation $nom de boby ; liste des skills fournies ajoutée (le modèle ne voit pas le catalogue) ; repli sans système de fichiers"
---

Rédige un document de passation qui résume la conversation en cours, pour qu'un agent tout neuf puisse poursuivre le travail. Enregistre-le dans le répertoire temporaire du système de l'utilisateur (`$TMPDIR`, sinon `/tmp` ; `%TEMP%` sous Windows), pas dans l'espace de travail courant. Si tu n'as pas accès au système de fichiers (cas d'un salon du council de boby), rends le document complet dans ta réponse, prêt à copier, sous un titre qui le désigne comme document de passation.

Inclus dans le document une section « Skills suggérées » qui nomme les skills boby que le prochain agent devrait invoquer (`$nom` dans le composer, ou lecture par l'outil `skills.view`). Boby fournit `grill-me`, `grilling`, `to-questionnaire`, `teach` et `handoff` (bibliothèque générale), `tdd`, `diagnosing-bugs`, `code-review`, `to-spec`, `implement-spec`, `triage` et `pr` (pack ingénieur) ; l'outil `skills.list`, si tu y as accès, donne la liste complète de l'instance.

Ne duplique pas un contenu déjà capturé dans d'autres artefacts (specs, plans, ADR, issues, commits, diffs). Fais-y référence par chemin ou par URL.

Masque toute information sensible, comme les clés d'API, les mots de passe ou les données personnelles identifiantes : écris `<MASQUÉ>` à leur place.

Si l'utilisateur a passé des arguments après `$handoff`, traite-les comme la description de ce sur quoi portera la prochaine session, et adapte le document en conséquence.
