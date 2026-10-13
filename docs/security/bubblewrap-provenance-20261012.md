# Provenance du pin bubblewrap — 12 octobre 2026

Le binaire conserve la version amont affichée 0.9.0, mais le paquet Ubuntu est
0.9.0-1ubuntu0.3 (amd64). Le suffixe de révision de distribution explique pourquoi
la sortie de version amont est inchangée. Le pin actuel n'est pas remplacé.

Le reçu JSON adjacent conserve les empreintes exactes, la signature vérifiée,
la stanza du paquet et les identités des métadonnées. Vérification exécutée sur
le VPS, en lecture seule : signature InRelease via gpgv avec le trousseau Ubuntu ;
SHA-256 de l'index décompressé comparé à la section SHA256 signée ; SHA-256 de
l'archive .deb comparé à l'index ; égalité du binaire installé avec celui extrait
de cette archive. Aucune installation, rétrogradation ou modification de politique.

Le script de reproduction est conservé avec les preuves du laboratoire sous
verify-bwrap-provenance28.py. Les archives et métadonnées originales restent sur
le VPS. Ces preuves qualifient le binaire mesuré, sans conclure à l'absence de
vulnérabilité dans le programme ni remplacer le contrôle de sécurité du candidat.
