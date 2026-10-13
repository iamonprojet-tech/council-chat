export type CanonicalCoverageInstrumenter = {
  instrumentSync(source: string, filename: string): string;
  lastSourceMap(): any;
  lastFileCoverage(): any;
};

export function createCanonicalJavaScriptInstrumenter(
  filename: string,
  options?: Record<string, unknown>,
): CanonicalCoverageInstrumenter;
