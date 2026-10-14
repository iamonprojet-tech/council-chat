// Spec 025 §6.1 : seul module qui lit les jetons GitHub du courtier ; importé seulement depuis broker/ (§4.3).
import { claimBrokerCredentialCapability, getBrokerCredential, getBrokerCredentialVersion, type BrokerCredential } from "../mcp/gateway/credentials.ts";

const CAPABILITY = claimBrokerCredentialCapability();

/** Jeton de lecture (résolution, revalidation) ou d'écriture (B4 et B4' seulement), avec sa version. */
export function brokerGithubToken(kind: "read" | "write"): BrokerCredential | null {
  return getBrokerCredential(CAPABILITY, "instance", "broker", `github:${kind}`, `broker:github:${kind}`);
}

/** Identifiant et version du jeton, sans le déchiffrer : compte inscrit dans l'enveloppe d'une proposition (§2.1). */
export function brokerGithubTokenVersion(kind: "read" | "write"): Omit<BrokerCredential, "value"> | null {
  return getBrokerCredentialVersion(CAPABILITY, "instance", "broker", `github:${kind}`, `broker:github:${kind}`);
}
