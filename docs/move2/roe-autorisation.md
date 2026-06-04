AUTORISATION DE TEST ET RÈGLES D'ENGAGEMENT (RoE)
Verdict d'Exploitabilité — Test de sécurité ciblé

---

**1. PARTIES**

| | Auditeur (prestataire) | Client mandant |
|---|---|---|
| Dénomination | {{NOM_AUDITEUR}} | {{RAISON_SOCIALE_CLIENT}} |
| Forme / SIREN | {{SIREN_AUDITEUR}} | {{SIREN_CLIENT}} |
| Adresse | {{ADRESSE_AUDITEUR}} | {{ADRESSE_CLIENT}} |
| Représentant signataire | {{NOM_REPRESENTANT_AUDITEUR}} | {{NOM_REPRESENTANT_CLIENT}} |
| Qualité du signataire | {{QUALITE_AUDITEUR}} | {{QUALITE_CLIENT}} (doit avoir pouvoir d'engager le Client) |
| Contact technique d'urgence | {{CONTACT_URGENCE_AUDITEUR}} | {{CONTACT_URGENCE_CLIENT}} (joignable pendant la fenêtre de test) |

**Objet** : le Client mandate l'Auditeur pour établir un *verdict d'exploitabilité* sur une (des) vulnérabilité(s) suspectée(s) ou rapportée(s), portant exclusivement sur le périmètre défini en §2.

---

**2. PÉRIMÈTRE AUTORISÉ (scope explicite)**

Seuls les actifs listés ci-dessous sont autorisés. **Tout actif non listé est HORS-SCOPE et son test est strictement interdit**, y compris s'il est techniquement accessible ou découvert pendant le test.

- Domaines / sous-domaines : {{DOMAINES_AUTORISES}}
- Adresses IP / CIDR : {{IP_CIDR_AUTORISES}}
- Applications / API / URL : {{APPS_URL_AUTORISEES}}
- Comptes de test fournis : {{COMPTES_TEST}}
- Vulnérabilité(s) ciblée(s) : {{REF_VULN_CIBLEE}} (réf. {{CVE_OU_TICKET}})
- Exclusions explicites (même si dans un range ci-dessus) : {{EXCLUSIONS}}

Hébergement / tiers : si tout ou partie du périmètre est hébergé par un tiers ({{HEBERGEUR_CLOUD}}), le Client confirme avoir obtenu les autorisations requises de ce tiers, ou décharge l'Auditeur de cette obligation et en assume la responsabilité.

---

**3. ATTESTATION DE PROPRIÉTÉ / AUTORISATION**

Le Client atteste être propriétaire des systèmes du §2, ou disposer d'un mandat écrit et valide l'autorisant à les faire tester, et garantit avoir le pouvoir d'engager toutes les entités concernées. Le Client garantit l'Auditeur contre toute réclamation de tiers résultant d'une autorisation insuffisante ou erronée fournie par le Client.

---

**4. FENÊTRE DE TEST**

- Début autorisé : {{DATE_HEURE_DEBUT}}
- Fin autorisée : {{DATE_HEURE_FIN}}
- Plages horaires imposées (le cas échéant) : {{PLAGES_HORAIRES}}
- Aucune action de test hors de cette fenêtre n'est autorisée.

---

**5. ACTIONS AUTORISÉES**

- Reconnaissance passive et active limitée au périmètre §2.
- Validation **non destructive** de l'exploitabilité de la vulnérabilité ciblée.
- Développement et exécution d'une preuve de concept (PoC) minimale, suffisante à établir le verdict, sans aller au-delà du nécessaire.
- Capture de preuves (logs, captures d'écran, requêtes/réponses) limitées à la démonstration.
- Test de rejeu post-correctif (re-test après patch), sur la même base.

---

**6. ACTIONS INTERDITES**

- Déni de service (DoS/DDoS), saturation, stress de charge, fuzzing agressif susceptible d'indisponibilité.
- Destruction, altération, chiffrement ou suppression de données.
- Exfiltration massive de données ; toute donnée réelle consultée est limitée au strict minimum probant et n'est ni copiée ni conservée au-delà du nécessaire.
- Pivot, mouvement latéral ou accès vers tout système hors-scope (§2).
- Ingénierie sociale, phishing, vishing, manipulation d'employés — **sauf accord écrit séparé** : {{SE_AUTORISE_OUI_NON}}.
- Modification d'identifiants, création de portes dérobées, installation de logiciels persistants.
- Tests sur données de production réelles de clients tiers / utilisateurs finaux sans accord explicite.

En cas de découverte d'une exposition critique imprévue (données sensibles accessibles, compromission préexistante), l'Auditeur **arrête le test** et notifie sans délai le contact d'urgence du Client.

---

**7. CONFIDENTIALITÉ**

Toute information obtenue durant la mission (résultats, preuves, données techniques, vulnérabilités) est strictement confidentielle. L'Auditeur ne divulgue rien à un tiers sans accord écrit du Client. Les preuves et données collectées sont supprimées par l'Auditeur dans un délai de {{DELAI_SUPPRESSION_JOURS}} jours après remise du rapport, sauf obligation légale ou demande écrite contraire du Client. Engagement réciproque de l'Auditeur et du Client.

---

**8. LIMITATION DE RESPONSABILITÉ**

L'Auditeur exécute la mission selon les règles de l'art et avec une obligation de moyens, sans garantie d'exhaustivité : un verdict "non exploité dans le cadre défini" ne garantit pas l'absence d'autres vulnérabilités. Le test de sécurité comporte un risque résiduel d'incident (indisponibilité, comportement inattendu) ; le Client reconnaît avoir des sauvegardes à jour et un environnement de repli. Sauf faute lourde ou intentionnelle de l'Auditeur, sa responsabilité est plafonnée au montant facturé pour la mission ({{MONTANT_MISSION}}). L'Auditeur n'est pas responsable des dommages indirects (perte d'exploitation, de données, d'image). Le Client demeure responsable des autorisations qu'il a fournies (§3).

---

**9. SIGNATURES**

Les parties reconnaissent avoir lu et accepté l'intégralité des présentes règles d'engagement. Aucun test ne débutera avant signature des deux parties.

| | Auditeur | Client mandant |
|---|---|---|
| Nom | {{NOM_REPRESENTANT_AUDITEUR}} | {{NOM_REPRESENTANT_CLIENT}} |
| Qualité | {{QUALITE_AUDITEUR}} | {{QUALITE_CLIENT}} |
| Signature | ______________________ | ______________________ |
| Date / Lieu | {{DATE_SIGN_AUDITEUR}} / {{LIEU}} | {{DATE_SIGN_CLIENT}} / {{LIEU}} |

Mention manuscrite recommandée côté Client : « Lu et approuvé, bon pour autorisation de test sur le périmètre défini. »

---

> ⚠️ **NOTE — Modèle à faire valider par un juriste.**
> Ce document est un modèle type fourni à titre d'outil opérationnel. Il **ne constitue pas un conseil juridique**. Avant tout usage, faites-le relire et adapter par un avocat / juriste compétent (droit français/UE), notamment sur les clauses de responsabilité, de confidentialité, de traitement des données personnelles (RGPD) et d'articulation avec le contrat de prestation. L'Auditeur reste tenu au cadre légal applicable (art. 323-1 et s. du Code pénal sur les atteintes aux STAD) : une autorisation du Client est nécessaire mais ne couvre que les systèmes que le Client est légitime à faire tester.
