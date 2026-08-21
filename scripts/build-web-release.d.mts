export class WebReleaseError extends Error {
  code: string;
  constructor(message: string, code?: string);
}

export function copyDependencySnapshot(source: string, destination: string): {
  entries: unknown[];
  entryCount: number;
  totalBytes: number;
  sha256: string;
};

export function snapshotDependencyTree(root: string): {
  entries: unknown[];
  entryCount: number;
  totalBytes: number;
  sha256: string;
};

export function removeExtraneousDependencies(root: string, problems: unknown): string[];
export function removeDanglingInternalSymlinks(root: string): string[];

export function validateReleaseOutput(root: string): {
  entries: unknown[];
  entryCount: number;
  totalBytes: number;
  sha256: string;
  files: Array<{ path: string; type: "file"; mode: number; bytes: number; sha256: string }>;
};

export function buildBubblewrapArgs(options: {
  source: string;
  dependencies: string;
  output: string;
  dependenciesWritable?: boolean;
}): string[];

export function parseWebReleaseArgs(argv: string[]): { repo: string; out?: string };

export function runWebRelease(options: { repo: string; out?: string }): Record<string, unknown>;
