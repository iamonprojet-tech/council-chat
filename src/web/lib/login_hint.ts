// Indication de l'écran de connexion. Le serveur n'affiche jamais le jeton
// (src/server/index.ts) : on dit où le lire, comme son message de démarrage.
export const LOGIN_TOKEN_HINT =
  "Colle ton token d'accès. boby ne l'affiche jamais : sur un Mac, lis-le avec " +
  "`security find-generic-password -a auth-token -s council-chat -w` dans le Terminal ; " +
  "sous Linux, il est dans ~/.config/council-chat/secrets.json (clé « council-chat:auth-token »).";
