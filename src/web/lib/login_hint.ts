// Indication de l'écran de connexion. Le serveur n'affiche jamais le jeton
// (src/server/index.ts) : on dit où le lire, comme son message de démarrage.
export const LOGIN_TOKEN_HINT =
  "Dans l'application boby du Mac, la connexion revient toute seule en moins d'une minute : il suffit d'attendre. " +
  "Dans un navigateur, collez la clé d'accès de boby (il ne l'affiche jamais) : sur un Mac, lisez-la avec " +
  "`security find-generic-password -a auth-token -s council-chat -w` dans le Terminal ; " +
  "sous Linux, elle est dans ~/.config/council-chat/secrets.json (clé « council-chat:auth-token »).";
