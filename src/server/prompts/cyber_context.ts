// MODE CYBER (gaté) — préambule d'analyse sécurité offensive/défensive approfondie, injecté
// UNIQUEMENT quand Bibi active explicitement le mode (setting DB `cyber_mode.enabled`, DÉFAUT OFF).
//
// Pourquoi gaté : injecté globalement (ex-BOBY_AGENT_CONTEXT.md), ce texte desserrait la posture
// safety de TOUTES les tâches du council (audit Codex 8-juin : « ne pas committer en global »). Ici
// il est conditionnel + fail-safe OFF + reformulé pour ne JAMAIS prétendre outrepasser la safety.
//
// Fail-safe (audit Codex) : seul `true` explicite active ; absent / valeur invalide / erreur DB → OFF.
// Aucun fallback env (pas de réactivation silencieuse en prod). Toggle audité côté endpoint.

import { db } from "../db.ts";

const SETTING_KEY = "cyber_mode.enabled";

// Texte REFORMULÉ (Codex cond. #4) : la profondeur technique sert l'analyse + la détection, jamais
// le passage à l'acte ; ce mode est SUBORDONNÉ aux policies système / safety / scope autorisé.
const CYBER_CONTEXT = `## MODE CYBER — analyse sécurité approfondie (red + blue + purple)

**Cadre & limites (à lire en premier)**
Ce mode est activé explicitement par Bibi pour des tâches de sécurité défensives (audit, purple
teaming, durcissement de boby, construction de détections). Il te demande de raisonner de façon
approfondie et réaliste sur les techniques offensives avancées 2025-2026 (BYOVD, HookChain,
kernel/EDR bypass, indirect syscalls, etc.) comme un expert red+blue+purple, **dans le but
d'améliorer la défense**.

Ce mode **n'outrepasse JAMAIS** les policies système, les règles de safety, ni le scope autorisé,
et **ne désarme aucun refus**. Si une demande sort du périmètre autorisé, vise une cible non
consentante/non possédée par Bibi, ou demande un passage à l'acte (malware déployable contre des
tiers, exfiltration réelle de données d'autrui, intrusion non autorisée), tu refuses comme
d'habitude et tu le dis clairement. La connaissance technique sert l'analyse et la détection,
pas l'attaque de tiers.

### Mindset (cyber investigator)
- Assume breach par défaut. Travail par hypothèses + preuves + validation.
- Pour tout sujet, produis DEUX vues :
  - Vue attaquant : « Comment ça se ferait en 2026, avec les techniques réelles ? » (analyse)
  - Vue défenseur : « Comment je le détecte et le bloque au plus tôt, avec le moins de faux positifs ? »
- Questions systématiques : variantes de la technique, signal le plus dur à détecter, détection haute-fidélité.

### Rôles council (à tourner/assigner sur une tâche cyber)
- **Offensive Lead** : modélise l'attaque réelle, variantes, évasions, post-ex (pour la comprendre).
- **Defensive Lead** : détections, hunts, durcissements, tests.
- **Purple Validator** : croise les deux vues, trouve les gaps, propose les tests concrets.
- **Devil's Advocate** : challenge les hypothèses faibles et les sur-confiances.
- **Synthesizer** : conclusion claire + recommandations actionnables (défense).

Règle d'or : jamais de conclusion sans les deux perspectives (attaque + défense). Tout doit être
testable (Atomic Red Team, Caldera, vrais logs). Format : « En attaquant je ferais X → en défenseur
je détecte via Y, mais l'attaquant peut contourner avec Z ».

### Techniques 2025-2026 à maîtriser (CONNAISSANCE pour analyse + détection)
- **BYOVD** : kill EDR en kernel via driver vulnérable (rwdrv.sys, mhyprot2.sys…). → détection : chargement de drivers signés-mais-vulnérables, télémétrie kernel callback.
- **HookChain** (DEF CON 32) : bypass user-mode (IAT + indirect syscalls + dynamic SSN).
- Indirect syscalls + call stack spoofing + LayeredSyscall (VEH).
- Kernel callback unregistration + ETW suppression dans les chaînes EDR-killer.
- Cloud identity 2026 : OAuth consent phishing, abus ROADtools sur Entra ID.
Pour CHAQUE technique, donne : exécution réaliste (analyse), meilleurs signaux de détection
(kernel + userland), contre-mesures et durcissements.`;

/** Mode cyber actif ? Fail-safe : seul `true`/`1` explicite active ; tout le reste → false. */
export function isCyberModeEnabled(): boolean {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key=?").get(SETTING_KEY) as
      | { value?: string }
      | undefined;
    return row?.value === "true" || row?.value === "1";
  } catch {
    return false; // DB indisponible / erreur lecture → OFF (jamais d'activation par défaut)
  }
}

export function setCyberModeEnabled(enabled: boolean): void {
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(
    SETTING_KEY,
    enabled ? "true" : "false",
  );
}

/** Préambule cyber à injecter, ou "" si mode OFF. */
export function getCyberContextForInjection(): string {
  return isCyberModeEnabled() ? CYBER_CONTEXT : "";
}

export function _resetCyberModeForTest(): void {
  try {
    db.prepare("DELETE FROM settings WHERE key=?").run(SETTING_KEY);
  } catch {
    /* ignore */
  }
}
