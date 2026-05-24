// Public entrypoint for safety primitives. Keep imports stable: downstream
// modules should only depend on what's re-exported here.

export {
  detect as detectAsi01,
  decideRouting as decideAsi01Routing,
  loadPatterns as loadAsi01Patterns,
  corpusVersion as asi01CorpusVersion,
  _resetPatterns as _resetAsi01Patterns,
  _setPatternsForTest as _setAsi01PatternsForTest,
} from "./asi01_detector.ts";

export type {
  RiskLevel,
  PatternDef,
  PatternHit,
  DetectionResult,
  RoutingAction,
  RoutingDecision,
} from "./asi01_detector.ts";

// Re-export du détecteur cross-IA déjà existant (PR injection).
export {
  detectPromptInjection,
  injectionScore,
  injectionVerdict,
} from "./prompt_injection.ts";

export type {
  InjectionCategory,
  InjectionHit,
  InjectionVerdict,
} from "./prompt_injection.ts";
