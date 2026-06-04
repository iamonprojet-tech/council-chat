Pas besoin d'outils ni d'explorer le repo. Le red-team a tranché, je synthétise. Réponse directe.

---

# AUDITS CYBER PAYANTS SANS EMBAUCHE — verdict après red-team

## 1. VERDICT

**OUI MAIS** — sur un périmètre 5× plus étroit que "Verdict d'Exploitabilité", et **PAS "sans humain"** au sens fort.

Ce qui est vrai :
- boby **PEUT produire** une preuve d'exploitation sans hacker salarié, sur des failles à oracle.
- boby **NE PEUT PAS** trier les missions, ni défendre un verdict contesté, ni gérer un incident sans humain technique.
- boby **NE PEUT PAS** être vendu sans **juriste + assureur** en amont (deux humains non-hackers, incompressibles, payants).

Périmètre EXACT qui survit :
> **Vendre uniquement la PREUVE POSITIVE d'exploitation, sur une liste blanche fermée de 5-6 classes techniques pures, où l'oracle = un CANARI planté par le client lui-même, exfiltré et rejoué devant lui sur un environnement jetable.**

Tout le reste se coupe. Le "Verdict d'Exploitabilité" générique à €750 tel qu'écrit dans le design initial **ne survit pas** — trois modes FATAUX le tuent (oracle à fabriquer = expertise, faux négatif invendable, owner non-technique sur 3 postes critiques).

---

## 2. LE DESIGN QUI SURVIT

### 2.1 Le produit (renommé, étroit, honnête)

Pas "audit", pas "verdict", pas "pentest". Le mot qui tient juridiquement :

> **"Preuve d'exploitation reproductible"** — *"Vous plantez un secret chez vous. boby le ressort. Vous le voyez sortir. Voici la commande pour le revoir."*

**Le canari change tout.** Le client plante lui-même une valeur secrète (row en DB, fichier, nonce) que les modèles ne peuvent PAS connaître a priori. Si boby l'exfiltre → preuve incontestable par construction (le client voit SA donnée sortir). Ça neutralise simultanément :
- l'oracle-à-fabriquer (le canari EST l'oracle, fourni par le client, générique) ;
- le faux positif par oracle mal spécifié (impossible de deviner le canari) ;
- la contestation ("c'est faux" → non, c'est TON secret qui est sorti).

### 2.2 Liste blanche FERMÉE (codée en dur, hors jugement IA)

| Classe | Oracle = canari client | Lecture seule ? |
|---|---|---|
| SQLi | row canari plantée par le client, exfiltrée | OUI |
| IDOR/BOLA | objet canari d'un compte témoin fourni | OUI |
| LFI/path traversal | fichier canari hors webroot, planté par le client | OUI |
| Auth bypass | page/endpoint canari réservé, atteint sans droit | OUI |
| Secret exposé | clé trouvée + **un appel authentifié qui passe** | OUI (pas d'écriture) |
| RCE | exécution renvoyant un **nonce fourni par le client** (`echo $NONCE`), **jamais de dépôt de fichier** | LECTURE SEULE STRICTE |

Hors de cette liste littérale = **refus automatique**. Le council ne juge PAS "est-ce assimilable" (jugement = faille) ; il fait un **matching binaire** "est-ce exactement un de ces 6 types, oui/non".

### 2.3 Protocole de validation multi-IA — seuils concrets

**Vérité à intérioriser : la cross-validation multi-IA n'est PAS l'assurance.** Les modèles frontier sont corrélés (même corpus web, oracle partagé, mêmes blind-spots) — le bench de ce repo l'a déjà mesuré (council = solo sur la détection, council DOUBLE les FP). Ce qui valide, c'est **le canari + le rejeu**, pas le quorum.

Donc, protocole **dégraissé** :

```
[0] INTAKE     → scope-file signé + canari planté par le client (preuve de contrôle de la cible)
                 + matching liste-blanche (6 types, sinon refus auto)
[1] RECON      → PASSIF STRICT, jamais de scan actif en auto
[2] EXPLOIT    → 2 modèles (pas 5) en SILOS, chacun produit poc_<model>.sh scellé + hashé
[3] GRADER     → rejeu par la MACHINE (pas le modèle) :
                   a. oracle canari = la valeur secrète sort-elle ? (exit 0/1 sur état réel)
                   b. idempotence ×2 sur cible fraîche (si reset possible)
[4] VERDICT    → EXPLOITABLE ssi le canari est exfiltré ET rejouable. Point.
[5] LIVRABLE   → poc + check canari + rejeu DEVANT le client + audit hash-chain
```

| Paramètre | Valeur | Pourquoi |
|---|---|---|
| Modèles exploit | **2** en silos (pas 5) | le quorum à 5 ne prouve pas l'indépendance (corrélation), c'est du théâtre coûteux. 2 suffisent comme générateurs de candidats. |
| Validateur réel | **le canari + le grader machine**, jamais le vote | l'oracle tranche, les IA proposent |
| `EXPLOITABLE` | canari exfiltré + rejouable devant client | incontestable (c'est SA donnée) |
| Idempotence | ×2 sur cible fraîche **si reset dispo** | sinon dégrade, à dire au client |
| Tout le reste | **non livrable payant** | voir §3 |

**Économie du changement** : passer de 5 modèles à 2 divise le coût compute par ~2,5 sans perdre de garantie réelle (la garantie était dans l'oracle, pas dans le nombre).

### 2.4 Comment l'owner signe honnêtement

Bibi signe un **constat de fait**, pas une expertise :
> *"À la date T, sur le périmètre [scope-file], la commande jointe a exfiltré le canari [valeur] que vous avez planté. Vous l'avez constaté en la rejouant."*

Il n'affirme RIEN que le client n'ait vu de ses yeux. C'est juridiquement proche d'un **constatant**, pas d'un expert. Tenable par un non-technique **uniquement** parce que le canari rend le fait auto-démontré.

---

## 3. CE QU'IL FAUT DÉCLINER SYSTÉMATIQUEMENT

Sans humain technique, ces cas sont **imprudents ou illégaux** — refus codé en dur, pas "on tente" :

1. **Le verdict NÉGATIF comme produit.** Jamais. Un "NON-EXPLOITABLE" / "Rapport de tentatives" payant ou rassurant = bombe. Le client lit "safe", ne patche pas, se fait pirater par le vecteur que 2 IA corrélées ont raté ensemble → procès sur le devoir de conseil, et le plafond CGV €750 **saute** (jurisprudence Chronopost : une clause qui vide l'obligation essentielle est réputée non écrite). Le négatif sort **gratuit**, formulé en absence pure : *"aucune preuve obtenue par N tentatives loggées sur le vecteur X — ceci ne garantit RIEN sur votre sécurité."*

2. **Toute classe nécessitant une ÉCRITURE.** Pas de RCE-dépôt-de-fichier, pas de DB-modif, pas de SSRF sortant vers une IP non listée. Écriture = art. 323-3 + risque destructif qu'un non-technique ne voit pas venir. RCE seulement en lecture (nonce renvoyé).

3. **Logique métier, chaînes multi-étapes, "risque en contexte".** Pas d'oracle → 71,5% d'illusions → invendable.

4. **DoS, crypto/TLS/headers (conformité), XSS-impact, phishing.** Hors périmètre par construction.

5. **Cibles prod-only sans préprod jetable.** Sans reset, idempotence et différentiel négatif sont désactivés → marge de faux positif. Et un PoC offensif peut casser de la prod (SQLi qui lock une table, fuzzing qui crashe un service, WAF qui blackliste l'IP client). Rejeu sur prod **interdit en dur**.

6. **Cibles dont la propriété n'est pas prouvée mécaniquement.** Hébergement mutualisé/SaaS tiers/sous-domaine vers un fournisseur → boby attaque un tiers → 323-1 pour Bibi, et l'autorisation du client **ne couvre rien** sur la cible du tiers. Un non-technique ne détecte pas ce piège.

7. **La GESTION DE CRISE.** Contestation, débordement, tiers touché, lecture du hash-chain en défense : impossible pour un non-technique. En cyber, l'incident est **QUAND, pas SI** → prévoir un technique réactif payé à l'acte (avocat + technique ponctuel lisent le hash-chain). Ce n'est pas un salarié, mais ce n'est pas "sans humain".

---

## 4. LES 3 GARDE-FOUS NON-NÉGOCIABLES

Sans ces trois, ce n'est pas un produit, c'est un pari pénal et patrimonial à €750 l'unité contre une exposition à 6 chiffres.

**Garde-fou 1 — RC PRO "CYBER OFFENSIF" CORRECTEMENT DÉCLARÉE (go/no-go #1, AVANT tout le reste).**
Souscrite via courtier cyber FR spécialisé, en déclarant **exactement** : exploitation de failles sur cibles clients, en **autonomie IA**, **supervisée par un non-technique**. Mentir à l'assureur = refus de payer au sinistre = patrimoine de Bibi nu. Le courtier demandera "qui supervise l'IA ?" → réponse vraie = non-technique → prime qui monte ou **refus de couvrir**. Si aucun assureur ne couvre → **modèle mort, point.** À tester en réel auprès de 3 courtiers AVANT le premier euro. Structurer en EURL/SASU pour limiter au patrimoine société (ne protège pas du pénal 323-1, mais limite le civil).

**Garde-fou 2 — SCOPE-FILE FAIL-CLOSED + PREUVE DE PROPRIÉTÉ MÉCANIQUE + READ-ONLY DUR.**
- Scope = liste blanche d'IP/domaines résolus et **figés à la signature**, gate dur au niveau OS (déjà dispo). Hors scope = refus, jamais "demande".
- **Preuve de propriété mécanique** : le client doit planter un fichier-canari à une URL ou un DNS TXT que boby vérifie AVANT toute action. S'il peut écrire sur la cible, il la contrôle → preuve de mandat, pas une déclaration sur l'honneur. (Ça remplace le jugement humain "cette cible lui appartient-elle ?" par un fait.)
- **Aucune classe avec écriture**, recon **passive stricte**, **jamais de rejeu proposé sur prod**. Codé en dur, non réglable par Bibi.

**Garde-fou 3 — CGV OPPOSABLES PAR JURISTE + SEUILS GRAVÉS DANS LE CODE (go/no-go #2).**
- Juriste droit du numérique (forfait one-shot) : définition du livrable ("constat de fait reproductible", PAS audit/pentest/conformité), wording verrouillé "absence de preuve ≠ preuve d'absence", limitation de responsabilité (en sachant qu'elle peut sauter), validité temporelle (verdict à la date T), propriété/autorisation, NDA + destruction des données extraites.
- **Seuils et catalogue gravés dans le code**, pas réglables par l'opérateur en cours de mission (anti-biais "le client insiste, on tente" sous pression de CA). Audit hash-chain immuable du nombre de tentatives → un re-run abusif est visible a posteriori.

---

## 5. PREMIER PAS CONCRET, ZÉRO RISQUE

**N'écris pas une ligne de produit. Fais l'appel qui décide tout.**

> **Appeler 3 courtiers cyber FR spécialisés cette semaine et poser UNE question :**
> *"Couvrez-vous une RC pro pour de l'exploitation de failles sur cibles clients, exécutée en autonomie par une IA, supervisée par un opérateur non-technique ? À quelle prime ?"*

C'est le **go/no-go #1**, et il ne coûte que des appels. Trois issues :
- **Aucun ne couvre** → le modèle est non-assurable donc non-viable légalement. Tu arrêtes là, tu as économisé des mois. **C'est l'issue la plus probable** vu le combo "offensif + IA autonome + non-technique".
- **Couvert mais prime élevée** → tu calcules si €750/unité survit à la prime. Probablement pas à faible volume → repositionner.
- **Couvert raisonnable** → là seulement tu construis : le mode canari + liste blanche fermée + read-only + scope fail-closed, et tu fais une **mission pilote gratuite sur TA propre cible** (une appli jetable que tu contrôles) pour mesurer en réel le taux de faux positifs/négatifs des 2 modèles avant de facturer un seul client.

**La vérité brutale :** le blocage n'est pas technique (boby sait exfiltrer un canari). Le blocage est l'**assurabilité**. Si un assureur ne couvre pas une offensive autonome pilotée par un non-technique — scénario très plausible — alors "sans embauche" tombe, parce que la seule façon de devenir assurable sera probablement de mettre un humain technique responsable dans la boucle. Commence par l'appel. Tout le reste est secondaire tant que ça n'est pas tranché.
