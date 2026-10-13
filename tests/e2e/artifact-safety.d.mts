export function validatePrivateTemporaryArtifact(
  path: string,
  options: { repoRoot: string; kind: "file" | "directory" },
): string;

export function snapshotTreeSha256(root: string): string;
