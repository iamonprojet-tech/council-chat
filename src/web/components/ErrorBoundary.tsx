// ErrorBoundary — empêche qu'une erreur de rendu (ex : une réponse LLM
// UNTRUSTED qui casse le markdown/highlight) ne white-screen tout le cockpit.
// React n'a pas d'équivalent hook pour les error boundaries → composant classe.
import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  /** Fallback custom : (error, reset) => UI. Sinon fallback par défaut. */
  fallback?: (error: Error, reset: () => void) => ReactNode;
  /** Étiquette pour les logs + le message par défaut (ex: "message", "app"). */
  label?: string;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Format string CONSTANT (1er arg) + valeurs en arguments séparés : évite
    // toute injection de format specifier (semgrep unsafe-formatstring).
    console.error(
      "[ErrorBoundary]",
      this.props.label ?? "",
      error.message,
      info.componentStack,
    );
  }

  reset = (): void => this.setState({ error: null });

  render(): ReactNode {
    if (this.state.error) {
      if (this.props.fallback) return this.props.fallback(this.state.error, this.reset);
      return (
        <div className="error-boundary" role="alert" style={{ padding: 12, color: "#b00", fontSize: 13 }}>
          <p style={{ margin: "0 0 6px" }}>
            ⚠️ Erreur d'affichage{this.props.label ? ` (${this.props.label})` : ""}.
          </p>
          <button type="button" onClick={this.reset}>Réessayer</button>
        </div>
      );
    }
    return this.props.children;
  }
}
