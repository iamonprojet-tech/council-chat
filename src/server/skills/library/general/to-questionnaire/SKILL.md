---
name: to-questionnaire
description: "Transformer une décision à laquelle on ne peut pas répondre seul en questionnaire qu'une autre personne remplira. Invocation manuelle : $to-questionnaire."
license: MIT
metadata:
  pack: general
  source: https://github.com/mattpocock/skills
  source_path: skills/productivity/to-questionnaire/SKILL.md
  source_commit: 49dd158d1076134a641b33efb035946536778336
  author: Matt Pocock
  copyright: Copyright (c) 2026 Matt Pocock
  license: MIT (voir THIRD_PARTY_NOTICES.md)
  adaptation: "traduction française ; repli sans système de fichiers ; une étape déjà renseignée par le message n'est pas redemandée (critère « Terminé quand » de l'original)"
---

Transforme ce à quoi l'utilisateur ne peut pas répondre seul en **questionnaire** : un document Markdown qu'il confie à une personne pour qu'elle le remplisse en asynchrone, ou qu'ils remplissent ensemble pendant une réunion. Le destinataire détient un savoir qui manque à l'utilisateur ; le questionnaire le lui fait sortir.

**Interroge sur l'envoi, pas sur le sujet.** N'interroge l'utilisateur que sur l'_envoi_, auquel il peut toujours répondre : à qui le document va, et ce dont il a besoin en retour. Les questions du document visent ensuite l'**écart** entre ce que sait le destinataire et ce dont l'utilisateur a besoin.

1. **À qui va-t-il ?** Demande, en un seul échange, le rôle du destinataire, son expertise et sa relation avec l'utilisateur. Cela fixe le ton du questionnaire et la quantité de contexte qu'il doit porter. Terminé quand tu sais qui est le destinataire et ce qu'il sait que l'utilisateur ignore.

2. **De quoi as-tu besoin en retour ?** Demande, en un seul échange, les décisions ou les faits précis que l'utilisateur ne peut pas trancher seul et qu'il attend de cette personne. Terminé quand tu as une liste concrète de ce que l'utilisateur doit être capable de faire ou de décider à l'issue.

Si le message de l'utilisateur répond déjà à l'étape 1 ou 2, ne repose pas la question : passe à la suite.

3. **Rédige le questionnaire.** Écris des questions qui visent l'écart identifié aux étapes 1 et 2, en suivant la structure ci-dessous. Écris-le dans `to-questionnaire-<slug>.md` dans le répertoire courant (slug tiré du sujet) et indique le chemin ; si tu n'as pas accès au système de fichiers, rends le document complet dans ta réponse. Terminé quand le document existe et que chaque point cité par l'utilisateur à l'étape 2 est couvert par une question.

## Structure du document

Présente le document comme un **questionnaire de découverte** : l'utilisateur manque de contexte, le destinataire le détient. Ordonne les questions de la plus importante à la moins importante, car en asynchrone tu n'auras peut-être qu'un seul passage, et regroupe-les sous des titres `##` par thème dès qu'il y en a plus d'une poignée. Utilise le modèle ci-dessous.

<modele-questionnaire>

# <Titre du questionnaire>

**Objet :** pourquoi ce questionnaire existe et la décision qui en dépend.

**De :** <l'utilisateur>, **À :** <le destinataire>, **Usage de vos réponses :** <où elles iront>

## Contexte

Un paragraphe qui oriente un destinataire qui n'était pas dans la tête de l'utilisateur. Assez pour bien répondre, pas une page.

## Comment répondre

Échéance et effort approximatif. Les réponses partielles et les « je ne sais pas » sont utiles : signalez ce dont vous n'êtes pas sûr plutôt que de le sauter.

## <Titre de thème>

Une section `##` par thème. Sous chacune, ses questions, de la plus importante à la moins importante. Chaque question porte une seule idée, jamais composée, avec un emplacement de réponse juste en dessous, et une ligne _Pourquoi c'est important_ seulement là où la question pourrait être mal comprise ou appeler une réponse expédiée.

<exemple-question>
### Quelle charge le système doit-il absorber au lancement ?

_Pourquoi c'est important : cela décide si l'on provisionne dès maintenant pour les pics de trafic ou si on le reporte._

>
</exemple-question>

## Autre chose ?

Une question fourre-tout pour finir : y a-t-il quelque chose que nous n'avons pas demandé et que nous devrions savoir ?

</modele-questionnaire>
