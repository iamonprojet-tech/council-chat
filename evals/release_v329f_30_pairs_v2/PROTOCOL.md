# BOBY V3.29F — protocole candidat 30 paires V2

État initial : `NOT_RUN`, crédit de réussite `0`. Ce paquet doit être validé
par Bibi avant toute campagne. La commande `run` n'est autorisée qu'avec un
fichier d'approbation humaine canonique et signé, lié au manifeste, au
`campaign_id`, à BASE, à FINAL et aux hashes des deux commandes.

## Autorité versionnée

- `pairs.v2.jsonl` : holdout neuf de 30 paires, 10 `code`, 10
  `research_analysis`, 10 `planning` ;
- `learning.v2.jsonl` : 18 principes séparés correspondant uniquement aux 18
  paires `learning_active` ; ce fichier n'est jamais injecté par le runner ;
- `criteria.v2.json` : définitions BASE/FINAL, ordre et seuils figés ;
- `runner.mjs` : validation, checkouts Git locaux isolés, puis collecte fraîche
  des 60 réponses ;
- `runner.test.mjs` : régressions du protocole ;
- `MANIFEST.sha256` : hashes de tous les fichiers d'autorité ci-dessus et du
  présent protocole. Le manifeste ne se référence pas lui-même.

Les IDs, prompts et principes V2 ont été rédigés pour ce paquet. Aucun fichier
de candidat, résultat, snapshot ou réponse d'une campagne antérieure n'est une
entrée autorisée. Le runner n'accepte ni chemin de dataset alternatif, ni
resume, ni import de réponses. Un répertoire de sortie déjà présent est refusé.
Le parent de chaque destination (sortie, checkout, copie aveuglée) est vérifié
avec `realpath`, comme les artefacts Continuity : un maillon symlinké ou un
parent réel situé dans le dépôt source ferme le run.
Chaque bras est matérialisé sous `output-dir/workspaces/` par un clone Git
strictement local, sans hardlink et sans checkout initial, puis placé en HEAD
détachée sur sa révision exacte. Le runner vérifie HEAD et un statut propre
avant et après chaque commande. Le clone exact reste une attestation hors du
sandbox et n'est jamais monté dans le process évalué. Un export Git séparé,
sans `.git` ni `evals/release_v329f_30_pairs_v2/`, devient `/workspace`; le
runner ne crée pas de worktree et ne modifie pas les métadonnées du dépôt
source.
Chaque provider démarre dans un groupe de processus Linux distinct. Timeout,
dépassement de sortie et fin normale tuent le PGID entier afin qu'aucun
descendant ne survive à la paire.

## Conditions gelées

`BASE` est exclusivement le commit
`997505e3a2bca6701b8fb21474a05a4349895ad1`, sans changement local. `FINAL`
est un commit propre descendant de BASE, choisi explicitement par Bibi après
validation de ce protocole. Hors `arm` et `revision`, les deux fichiers de
commande doivent être sémantiquement identiques octet pour octet sur
`schema_version`, `argv`, `env_names`, `model_id` et `runtime_id`. Leurs deux
hashes restent liés par la signature humaine. `argv[0]` est un chemin absolu
root-owned et non writable par groupe/autres sous `/usr/bin` ou
`/usr/local/bin`; son chemin et son hash sont attestés au début de la campagne,
puis comparés à cette attestation avant et après chaque appel. `arm` et
`revision` servent uniquement à sélectionner le checkout et à étiqueter la
collecte : le process enfant ne reçoit ni `BOBY_EVAL_ARM` ni
`BOBY_EVAL_REVISION`. Une paire reçoit exactement le même JSON d'entrée et le
même environnement sur les deux bras. Les rubriques et les principes learning
ne sont pas transmis au modèle évalué.

Le clone utilise exclusivement le dépôt local comme source, désactive prompts,
hooks et smudge LFS, et n'a besoin d'aucun accès réseau. Toute révision absente,
non descendante, HEAD différente ou mutation de la copie pendant un appel fait
échouer la campagne.

Chaque appel est enfermé par `/usr/bin/bwrap` avec `/workspace` read-only,
`/usr`, `/bin`, `/sbin`, `/lib*` et le strict nécessaire sous `/etc`. `/tmp` et
`/home` sont des tmpfs, `/proc` appartient au PID namespace privé, et ni le
dépôt source, ni les clones d'attestation, ni l'autorité V2 ne sont montés. Le
`PATH` intérieur est figé à `/usr/local/bin:/usr/bin:/bin`.

L'ordre est contrebalancé : BASE puis FINAL sur les numéros impairs, FINAL puis
BASE sur les pairs. Une seule répétition est autorisée par bras. Les réponses
sont collectées sans score dans `responses.jsonl`; une revue aveugle applique
ensuite exclusivement les axes, hard fails et seuils de `criteria.v2.json`.

## Validation locale autorisée avant décision humaine

```bash
node --test evals/release_v329f_30_pairs_v2/runner.test.mjs
node evals/release_v329f_30_pairs_v2/runner.mjs validate
```

Ces commandes ne lancent aucun provider et ne créent aucun résultat de
campagne.

Les tests unitaires peuvent injecter une autorité d'une paire et des exécuteurs
locaux factices. Ce chemin n'est pas exposé par la CLI : ses métadonnées portent
`test_fixture: true` et sa terminaison `TEST_FIXTURE_COMPLETE`, état inéligible
à tout verdict de campagne.

## Entrées requises après validation humaine

Chaque fichier de commande externe respecte ce schéma, sans secret dans
`argv`; les secrets restent dans les variables nommées par `env_names` :

```json
{
  "schema_version": "boby.release-v329f.command.v2",
  "arm": "BASE",
  "revision": "997505e3a2bca6701b8fb21474a05a4349895ad1",
  "argv": ["/usr/local/bin/provider-wrapper", "--jsonl"],
  "env_names": ["PROVIDER_API_KEY"],
  "model_id": "modele-identique",
  "runtime_id": "runtime-identique"
}
```

Le trust anchor est fixé dans le runner à
`/etc/boby/evals/v329f-30-pairs-v2.allowed_signers`; aucun argument ni variable
d'environnement ne peut le remplacer. Le fichier et toute la chaîne `/`,
`/etc`, `/etc/boby`, `/etc/boby/evals` doivent appartenir à `uid 0`, ne pas être
des symlinks et ne pas être writables par groupe/autres. Le principal OpenSSH
est figé à `boby-v329f-release-approver` et le namespace à
`boby-release-v329f-30-pairs-v2`. Le présent paquet ne crée ni ne modifie ce
trust anchor système.

Le fichier d'approbation externe doit être l'unique ligne JSON suivante, dans
cet ordre exact, terminée par LF. Toute autre sérialisation est refusée avant
la vérification OpenSSH. L'approbation est à usage unique et liée
cryptographiquement au `campaign_id`, aux hashes du manifeste, des critères et
du runner, au `output_dir` canonique réel, à l'action figée
`boby.release-v329f.30-pairs.v2.run`, à l'utilisateur et au nonce. Un autre
`output_dir` ou un replay du même nonce/`campaign_id` ferme le run. Le registre
de consommation est `/var/lib/boby/evals/v329f-30-pairs-v2/consumed` ; le
présent paquet ne le crée pas.

```json
{"schema_version":"boby.release-v329f.human-approval.v2","approved_by_human":true,"campaign_id":"v329f-v2-identifiant-neuf","manifest_sha256":"SHA256_DU_MANIFEST","criteria_sha256":"SHA256_CRITERIA","runner_sha256":"SHA256_RUNNER","output_dir":"/chemin/absolu/inexistant","action":"boby.release-v329f.30-pairs.v2.run","user":"identifiant-humain","nonce":"SHA256_NONCE_UNIQUE","base_revision":"997505e3a2bca6701b8fb21474a05a4349895ad1","final_revision":"COMMIT_FINAL_40_HEX","base_command_sha256":"SHA256_BASE_COMMAND_JSON","final_command_sha256":"SHA256_FINAL_COMMAND_JSON","approved_at":"DATE_ISO_8601"}
```

L'humain signe ces bytes avec son identité autorisée, hors de ce chantier :

```bash
ssh-keygen -Y sign -f /chemin/cle-humaine -n boby-release-v329f-30-pairs-v2 /chemin/approval.json
```

Le runner vérifie avec `/usr/bin/ssh-keygen`, des arguments séparés et
`shell:false`. La signature doit elle-même être un fichier régulier, non
symlink et non writable par groupe/autres. Une ancre, signature ou chaîne de
répertoires absente ou non sûre ferme le run.

Après validation humaine seulement, l'invocation est :

```bash
node evals/release_v329f_30_pairs_v2/runner.mjs run \
  --approval-file /chemin/approval.json \
  --approval-signature-file /chemin/approval.json.sig \
  --base-command-file /chemin/base-command.json \
  --campaign-id v329f-v2-identifiant-neuf \
  --final-command-file /chemin/final-command.json \
  --output-dir /chemin/absolu/inexistant
```

Le présent chantier s'arrête avant cette invocation.
