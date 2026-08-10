import { useState } from "react";
import { runLoginAttempt, type LoginResponse } from "../lib/login_attempt.ts";
import "../styles/login.css";

interface Props {
  onLogin: (token: string) => Promise<LoginResponse>;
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
      if (!r.ok) setErr(r.error ?? "Token invalide");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-cl">
      <div className="login-cl__card">
        <div className="login-cl__brand">
          🐶 boby
        </div>
        <p className="login-cl__hint">
          Colle ton token d'accès (affiché par le backend à son premier
          démarrage).
        </p>
        <input
          className="login-cl__input"
          type="password"
          placeholder="Token d'accès"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
          }}
          autoFocus
        />
        {err && <div className="login-cl__err">{err}</div>}
        <button
          className="login-cl__btn"
          disabled={busy || !token.trim()}
          onClick={submit}
        >
          {busy ? "…" : "Se connecter"}
        </button>
      </div>
    </div>
  );
}
