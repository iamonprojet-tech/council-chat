import { useState } from "react";
import "../styles/login.css";

interface Props {
  onLogin: (token: string) => Promise<{ ok: boolean; error?: string }>;
}

export function LoginScreen(props: Props): React.ReactElement {
  const [token, setToken] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    const accessToken = token.trim();
    if (!accessToken || busy) return;
    setBusy(true);
    setErr("");
    const result = await props.onLogin(accessToken);
    setBusy(false);
    if (!result.ok) setErr(result.error ?? "Token invalide");
  };

  return (
    <div className="login-cl">
      <div className="login-cl__card">
        <div className="login-cl__brand">Boby Workspace</div>
        <p className="login-cl__hint">
          Espace de travail privé multi-IA. Colle le token d’accès affiché par
          le backend lors de son initialisation.
        </p>
        <input
          className="login-cl__input"
          type="password"
          placeholder="Token d’accès"
          value={token}
          onChange={(event) => setToken(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void submit();
          }}
          autoFocus
          autoComplete="current-password"
        />
        {err && <div className="login-cl__err">{err}</div>}
        <button
          className="login-cl__btn"
          disabled={busy || !token.trim()}
          onClick={() => void submit()}
        >
          {busy ? "Connexion…" : "Ouvrir le workspace"}
        </button>
      </div>
    </div>
  );
}
