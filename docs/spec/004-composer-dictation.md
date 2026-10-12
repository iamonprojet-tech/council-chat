# 004 — Dictée dans le composer

- **Statut** : proposed
- **Auteur** : Claude (mandat Bibi, session du 13 octobre 2026)
- **Date** : 2026-10-13
- **Lien PR** : <à remplir au merge>
- **Supersedes** : —
- **Veille** : `docs/briefs/VEILLE-FEATURES-2026-10-13.md` §3 ligne 4 (Munder Difflin
  Free Flow / Stapler, Hermes STT, Cline entrée vocale, Devin voix live).

---

## Goal

Bibi parle à boby depuis le téléphone ou le Mac : un bouton micro dans le composer
transcrit la voix dans le brouillon, qu'il relit et envoie lui-même.

## Non-goals

- Pas de transcription côté serveur, pas de modèle Whisper, pas d'API payante :
  reconnaissance par le navigateur (API Web Speech, sur l'appareil pour iOS Safari).
- Pas d'envoi automatique : le transcript rejoint le brouillon, jamais le fil.
- Pas de synthèse vocale (lecture des réponses), pas de mode conversation vocale.
- Pas d'enregistrement audio conservé : rien ne quitte le navigateur par boby.
- Pas de commandes vocales (« envoie », « efface »).

## Constraints

- **Plateforme** : `SpeechRecognition` ou `webkitSpeechRecognition` ; si absent, le
  bouton n'est pas rendu (zéro régression sur Firefox).
- **Langue** : `fr-FR` par défaut, suit `navigator.language` si elle commence par
  `fr`, sinon `fr-FR` quand même (Bibi écrit en français).
- **Accessibilité** : bouton avec `aria-label` et `aria-pressed`, état visible
  (texte « Écoute… »), arrêt au clic, à la perte de focus de l'onglet et en cas
  d'erreur ; aucune boucle de redémarrage silencieuse.
- **Chirurgie** : un module `src/web/lib/dictation.ts` testable sans DOM, un bouton
  et deux lignes d'état dans `Composer.tsx`. Pas de dépendance.
- **Données** : le transcript est traité comme du texte saisi ; il passe par les
  mêmes garde-fous que le clavier (coût estimé, confirmation, commandes `/`).

## Inputs

| Source | Forme | Validation | Notes |
|---|---|---|---|
| Clic sur le micro | toggle | désactivé si `busy` | démarre ou arrête l'écoute |
| `onresult` du navigateur | transcripts intermédiaires et finaux | finaux uniquement ajoutés au brouillon, intermédiaires affichés en aperçu | `continuous: true`, `interimResults: true` |
| `onerror` / `onend` | événements | `not-allowed` → message permission ; `no-speech` silencieux | état remis à « inactif » |

## Outputs

| Destination | Forme | Garanties | Notes |
|---|---|---|---|
| Brouillon du composer | texte existant + espace + transcript final | jamais envoyé seul ; curseur et menus `/` `@` inchangés | |
| Ligne d'aperçu | transcript intermédiaire en gris | disparaît à l'arrêt | |
| Message d'erreur | texte court sous le composer | permission refusée, micro indisponible | |

## Acceptance

- [ ] `dictation.test.ts` (node, faux `SpeechRecognition`) : `isDictationSupported`
      vrai/faux selon la présence de l'API ; `start` configure `lang`, `continuous`,
      `interimResults` ; un résultat final appelle `onFinal` avec le texte, un
      intermédiaire appelle `onInterim` ; `stop` appelle `recognition.stop` ;
      `onerror` remonte un libellé lisible et met fin ; `start` deux fois ne crée
      qu'une reconnaissance.
- [ ] `npm run check` vert ; `npm run build` vert ; couverture des lignes du diff ≥ 80 %
      sur le module (le bouton React n'est pas testé en node, il est trivial).
- [ ] Sur Firefox (API absente) : aucun bouton, composer identique à avant.

## Risques / questions ouvertes

- Chrome desktop envoie l'audio aux serveurs Google pour la reconnaissance ; iOS
  Safari et macOS Safari traitent sur l'appareil. C'est le comportement du
  navigateur, documenté ici pour que Bibi choisisse son navigateur en conscience.
- Qualité variable des transcripts : Bibi relit avant d'envoyer, par design.
