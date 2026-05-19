import { useState } from "react";

interface Props {
  onLogin: (token: string) => Promise<{ ok: boolean; error?: string }>;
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
    const r = await props.onLogin(t);
    setBusy(false);
    if (!r.ok) setErr(r.error ?? "Token invalide");
  };

  return (
    <div className="login">
      <div className="login__card">
        <div className="login__brand">
          Council<span> Chat</span>
        </div>
        <p className="login__hint">
          Colle ton token d'accès. Au premier démarrage du backend il est
          affiché une fois dans le terminal ; il est aussi stocké dans le
          Keychain macOS sous le service <code>council-chat</code>, account
          <code>auth-token</code>.
        </p>
        <input
          type="password"
          placeholder="Token d'accès"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
          }}
          autoFocus
        />
        {err && <div className="login__err">{err}</div>}
        <button
          className="btn btn--primary"
          disabled={busy || !token.trim()}
          onClick={submit}
        >
          {busy ? "…" : "Se connecter"}
        </button>
      </div>
    </div>
  );
}
