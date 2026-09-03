// Descriptions FR concises pour les outils dont la description vient d'un
// serveur EXTERNE en anglais (Composio gmail/github, MCP filesystem distant).
// Ces descriptions ne sont PAS hardcodées dans nos adapters : on les remplace
// au point d'upsert du registry (gateway/bootstrap.ts) par une version FR
// courte — meilleure que le texte Composio verbeux pour l'UI ET le pool LLM.
//
// Clé = tool_id exact (cf. tools_registry). Les outils hardcodés chez nous
// (playwright, e2b, git, gh, npm, boby_local, higgsfield, browser_agent) sont
// déjà FR à la source — pas besoin d'override ici.

export const TOOL_DESCRIPTION_FR: Record<string, string> = {
  // ── filesystem (serveur MCP distant) ──────────────────────────────────
  "filesystem.create_directory": "Crée un dossier ; son dossier parent doit déjà exister. Créer les parents dans l'ordre.",
  "filesystem.directory_tree": "Renvoie l'arborescence récursive (JSON) d'un dossier.",
  "filesystem.edit_file": "Édite un fichier texte par remplacement de lignes ; renvoie un diff style git.",
  "filesystem.get_file_info": "Renvoie les métadonnées d'un fichier/dossier (taille, dates, droits, type).",
  "filesystem.list_allowed_directories": "Liste les dossiers auxquels le serveur a accès.",
  "filesystem.list_directory": "Liste les fichiers et dossiers d'un chemin ([FILE]/[DIR]).",
  "filesystem.list_directory_with_sizes": "Liste un dossier avec la taille de chaque entrée.",
  "filesystem.move_file": "Déplace ou renomme un fichier/dossier (échoue si la cible existe).",
  "filesystem.read_file": "Lit le contenu texte d'un fichier (déprécié : préférer read_text_file).",
  "filesystem.read_media_file": "Lit un fichier image/audio ; renvoie les données base64 + le type MIME.",
  "filesystem.read_multiple_files": "Lit plusieurs fichiers en une seule fois.",
  "filesystem.read_text_file": "Lit le contenu texte complet d'un fichier.",
  "filesystem.search_files": "Recherche récursive de fichiers/dossiers par motif glob.",
  "filesystem.write_file": "Crée ou écrase entièrement un fichier (attention : sans avertissement).",

  // ── github (Composio) ─────────────────────────────────────────────────
  "github.GITHUB_CREATE_AN_ISSUE": "Crée une issue dans un dépôt GitHub.",
  "github.GITHUB_CREATE_AN_ISSUE_COMMENT": "Ajoute un commentaire à une issue ou pull request.",
  "github.GITHUB_CREATE_A_PULL_REQUEST": "Crée une pull request (branches base et head requises).",
  "github.GITHUB_CREATE_A_REFERENCE": "Crée une nouvelle référence Git (branche ou tag).",
  "github.GITHUB_CREATE_A_REVIEW_COMMENT_FOR_A_PULL_REQUEST": "Ajoute un commentaire de revue sur le diff d'une pull request.",
  "github.GITHUB_GET_AN_ISSUE": "Récupère le détail d'une issue.",
  "github.GITHUB_GET_A_PULL_REQUEST": "Récupère le détail d'une pull request.",
  "github.GITHUB_GET_A_REPOSITORY": "Récupère les informations d'un dépôt GitHub.",
  "github.GITHUB_GET_REPOSITORY_CONTENT": "Lit un fichier ou liste un dossier d'un dépôt.",
  "github.GITHUB_LIST_COMMITS_ON_A_PULL_REQUEST": "Liste les commits d'une pull request.",
  "github.GITHUB_LIST_PULL_REQUESTS": "Liste les pull requests d'un dépôt.",
  "github.GITHUB_LIST_REPOSITORY_ISSUES": "Liste les issues (et pull requests) d'un dépôt.",

  // ── gmail (Composio) ──────────────────────────────────────────────────
  "gmail.GMAIL_ADD_LABEL_TO_EMAIL": "Ajoute ou retire des libellés Gmail sur un message.",
  "gmail.GMAIL_BATCH_DELETE_MESSAGES": "Supprime définitivement plusieurs messages en masse (sans corbeille, irréversible).",
  "gmail.GMAIL_BATCH_MODIFY_MESSAGES": "Modifie les libellés de plusieurs messages en un appel (jusqu'à 1000).",
  "gmail.GMAIL_CREATE_EMAIL_DRAFT": "Crée un brouillon d'email Gmail.",
  "gmail.GMAIL_CREATE_FILTER": "Crée un filtre Gmail (critères + actions).",
  "gmail.GMAIL_CREATE_LABEL": "Crée un libellé Gmail (renvoie son labelId).",
  "gmail.GMAIL_CREATE_PROMPT_POST": "Envoie un prompt one-shot à l'agent de contenu Sanity.",
  "gmail.GMAIL_DELETE_DRAFT": "Supprime définitivement un brouillon (irréversible).",
  "gmail.GMAIL_DELETE_FILTER": "Supprime un filtre Gmail par son ID.",
  "gmail.GMAIL_DELETE_LABEL": "Supprime définitivement un libellé utilisateur (pas les libellés système).",
  "gmail.GMAIL_DELETE_MESSAGE": "Supprime définitivement un message par son ID.",
  "gmail.GMAIL_DELETE_THREAD": "Supprime définitivement un fil et tous ses messages (irréversible).",
  "gmail.GMAIL_FETCH_EMAILS": "Récupère une liste d'emails (filtres, pagination, contenu optionnel).",
  "gmail.GMAIL_FETCH_MESSAGE_BY_ID": "Récupère le contenu complet d'un email par son ID.",
  "gmail.GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID": "Récupère un message précis par son message_id.",
  "gmail.GMAIL_FETCH_MESSAGE_BY_THREAD_ID": "Récupère les messages d'un fil par son thread_id.",
  "gmail.GMAIL_FORWARD_MESSAGE": "Transfère un message existant (corps et pièces jointes conservés).",
  "gmail.GMAIL_GET_ATTACHMENT": "Récupère une pièce jointe par son ID (données base64, ~25 Mo max).",
  "gmail.GMAIL_GET_AUTO_FORWARDING": "Récupère la configuration de transfert automatique.",
  "gmail.GMAIL_GET_CONTACTS": "Récupère les contacts du compte Google.",
  "gmail.GMAIL_GET_DRAFT": "Récupère un brouillon Gmail par son ID.",
  "gmail.GMAIL_GET_FILTER": "Récupère un filtre Gmail par son ID.",
  "gmail.GMAIL_GET_LABEL": "Récupère le détail d'un libellé Gmail.",
  "gmail.GMAIL_GET_LANGUAGE_SETTINGS": "Récupère les réglages de langue d'affichage.",
  "gmail.GMAIL_GET_PEOPLE": "Récupère une personne précise ou liste les « Autres contacts ».",
  "gmail.GMAIL_GET_PROFILE": "Récupère le profil Gmail (adresse, totaux messages/fils, historyId).",
  "gmail.GMAIL_GET_THREAD": "Récupère tous les messages d'un fil.",
  "gmail.GMAIL_GET_VACATION_SETTINGS": "Récupère les réglages du répondeur d'absence.",
  "gmail.GMAIL_IMPORT_MESSAGE": "Importe un message dans la boîte (avec scan/classement standard).",
  "gmail.GMAIL_INSERT_MESSAGE": "Insère un message dans la boîte sans l'envoyer (type IMAP APPEND).",
  "gmail.GMAIL_LIST_CSE_IDENTITIES": "Liste les identités chiffrées côté client (CSE).",
  "gmail.GMAIL_LIST_CSE_KEYPAIRS": "Liste les paires de clés de chiffrement côté client (CSE).",
  "gmail.GMAIL_LIST_DRAFTS": "Liste les brouillons (verbose=true pour le détail).",
  "gmail.GMAIL_LIST_FILTERS": "Liste tous les filtres Gmail de la boîte.",
  "gmail.GMAIL_LIST_FORWARDING_ADDRESSES": "Liste les adresses de transfert autorisées.",
  "gmail.GMAIL_LIST_HISTORY": "Liste l'historique des changements depuis un startHistoryId (sync incrémentale).",
  "gmail.GMAIL_LIST_LABELS": "Liste tous les libellés (système et utilisateur).",
  "gmail.GMAIL_LIST_SEND_AS": "Liste les alias d'expéditeur (send-as) du compte.",
  "gmail.GMAIL_LIST_SMIME_INFO": "Liste les configs S/MIME d'un alias d'expéditeur.",
  "gmail.GMAIL_LIST_THREADS": "Liste les fils d'emails (filtres, pagination).",
  "gmail.GMAIL_MODIFY_THREAD_LABELS": "Ajoute ou retire des libellés sur un fil entier.",
  "gmail.GMAIL_MOVE_THREAD_TO_TRASH": "Met un fil entier à la corbeille.",
  "gmail.GMAIL_MOVE_TO_TRASH": "Met un message à la corbeille (récupérable).",
  "gmail.GMAIL_PATCH_LABEL": "Modifie un libellé utilisateur (pas les libellés système).",
  "gmail.GMAIL_PATCH_SEND_AS": "Modifie un alias d'expéditeur (send-as).",
  "gmail.GMAIL_REPLY_TO_THREAD": "Répond dans un fil existant (sujet d'origine conservé).",
  "gmail.GMAIL_SEARCH_EMAILS": "Recherche des emails (alias de GMAIL_FETCH_EMAILS).",
  "gmail.GMAIL_SEARCH_PEOPLE": "Recherche des contacts (noms, emails, téléphones, organisations).",
  "gmail.GMAIL_SEND_DRAFT": "Envoie un brouillon existant tel quel (destinataires déjà définis).",
  "gmail.GMAIL_SEND_EMAIL": "Envoie un email (immédiat et irréversible — vérifier avant).",
  "gmail.GMAIL_SETTINGS_GET_IMAP": "Récupère les réglages IMAP du compte.",
  "gmail.GMAIL_SETTINGS_GET_POP": "Récupère les réglages POP du compte.",
  "gmail.GMAIL_SETTINGS_SEND_AS_GET": "Récupère la config d'un alias d'expéditeur précis.",
  "gmail.GMAIL_STOP_WATCH": "Arrête les notifications push de la boîte.",
  "gmail.GMAIL_UNTRASH_MESSAGE": "Restaure un message depuis la corbeille.",
  "gmail.GMAIL_UNTRASH_THREAD": "Restaure un fil depuis la corbeille.",
  "gmail.GMAIL_UPDATE_DRAFT": "Remplace le contenu d'un brouillon existant (par son ID).",
  "gmail.GMAIL_UPDATE_IMAP_SETTINGS": "Modifie les réglages IMAP du compte.",
  "gmail.GMAIL_UPDATE_LABEL": "Modifie les propriétés d'un libellé existant.",
  "gmail.GMAIL_UPDATE_LANGUAGE_SETTINGS": "Modifie la langue d'affichage.",
  "gmail.GMAIL_UPDATE_POP_SETTINGS": "Modifie les réglages POP du compte.",
  "gmail.GMAIL_UPDATE_SEND_AS": "Modifie un alias d'expéditeur (nom, signature, reply-to, SMTP).",
  "gmail.GMAIL_UPDATE_USER_ATTRIBUTES_VALUES": "Met à jour des attributs personnalisés d'un utilisateur.",
  "gmail.GMAIL_UPDATE_VACATION_SETTINGS": "Configure le répondeur d'absence.",
};

/** Renvoie la description FR si on en a une pour ce tool_id, sinon le fallback. */
export function frToolDescription(toolId: string, fallback: string): string {
  return TOOL_DESCRIPTION_FR[toolId] ?? fallback;
}
