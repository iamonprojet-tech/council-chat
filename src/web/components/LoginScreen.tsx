import { useState } from "react";
import { runLoginAttempt, type LoginResponse } from "../lib/login_attempt.ts";
import { LOGIN_TOKEN_HINT } from "../lib/login_hint.ts";
import "../styles/login.css";

interface Props {
  onLogin: (token: string) => Promise<LoginResponse>;
  /** Pourquoi on revient ici (session expirée), dit avant le champ. */
  notice?: string;
}

export function LoginScreen(props: Props): React.ReactElement {
  const [token, setToken] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    const t = token.trim();
    if (!t || busy) return;
    setBusy(true);
    setErr("");
    // try/finally : si onLogin throw (fetch réseau), le bouton ne doit
    // pas rester bloqué sur « … » sans message (bug login UI).
    try {
      const r = await runLoginAttempt(props.onLogin, t);
      if (!r.ok) setErr(r.error ?? "Clé d'accès refusée");
    } finally {
      setBusy(false);
    }
  };

  // BOBY-AUDIT-0016 — accessibilité de l'écran de connexion :
  //  · repère `main` et titre de niveau 1 (la page n'avait aucune structure) ;
  //  · `label` réellement associé au champ (le seul intitulé était un
  //    placeholder, invisible pour un lecteur d'écran une fois la saisie
  //    commencée) ;
  //  · `autocomplete` explicite, sans lequel un gestionnaire de mots de passe
  //    ne peut ni proposer ni enregistrer le jeton ;
  //  · `form` : la touche Entrée est gérée nativement, plus par un
  //    `onKeyDown` que la navigation clavier ne découvre pas ;
  //  · `role="alert"` pour que l'échec soit ANNONCÉ, pas seulement affiché.
  return (
    <main className="login-cl">
      <form
        className="login-cl__card"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h1 className="login-cl__brand">
          🐶 boby
        </h1>
        {props.notice && (
          <p className="login-cl__err" role="status">
            {props.notice}
          </p>
        )}
        <p className="login-cl__hint" id="login-cl-hint">
          {LOGIN_TOKEN_HINT}
        </p>
        <label className="login-cl__label" htmlFor="login-cl-token">
          Clé d'accès
        </label>
        <input
          id="login-cl-token"
          name="token"
          className="login-cl__input"
          type="password"
          autoComplete="current-password"
          aria-describedby="login-cl-hint"
          aria-invalid={err ? true : undefined}
          placeholder="Clé d'accès"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          autoFocus
        />
        {err && (
          <div className="login-cl__err" role="alert">
            {err}
          </div>
        )}
        <button
          type="submit"
          className="login-cl__btn"
          disabled={busy || !token.trim()}
        >
          {busy ? "…" : "Se connecter"}
        </button>
      </form>
    </main>
  );
}
