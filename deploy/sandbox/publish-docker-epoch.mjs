#!/usr/bin/env node

import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function required(env, name) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} manquant`);
  return value;
}

export function endpointSha256(dockerHost) {
  return createHash("sha256").update(dockerHost).digest("hex");
}

export function validatePublisherEnvironment(env) {
  if (env === undefined) env = process.env;
  const dockerHost = required(env, "DOCKER_HOST");
  const socketPath = required(env, "BOBY_DOCKER_SOCKET_PATH");
  const dataRoot = required(env, "BOBY_DOCKER_DATA_ROOT");
  const epochFile = required(env, "BOBY_DOCKER_EPOCH_FILE");
  const invocationId = required(env, "INVOCATION_ID");
  if (!socketPath.startsWith("/") || dockerHost !== `unix://${socketPath}` ||
      !socketPath.includes("/boby-docker/") || !dataRoot.startsWith("/") ||
      !epochFile.startsWith("/") || !/^[a-f0-9]{32}$/.test(invocationId)) {
    throw new Error("frontière daemon Docker dédié invalide");
  }
  return { dockerHost, socketPath, dataRoot: resolve(dataRoot), epochFile: resolve(epochFile), invocationId };
}

function parseInfo(stdout) {
  const fields = stdout.trim().split("|");
  if (fields.length !== 3) throw new Error("docker info incomplet");
  let engineId;
  let dockerRootDir;
  let securityOptions;
  try {
    engineId = JSON.parse(fields[0]);
    dockerRootDir = JSON.parse(fields[1]);
    securityOptions = JSON.parse(fields[2]);
  } catch {
    throw new Error("docker info non JSON");
  }
  if (typeof engineId !== "string" || !/^[a-zA-Z0-9:_.-]{8,128}$/.test(engineId) ||
      typeof dockerRootDir !== "string" || !Array.isArray(securityOptions) ||
      !securityOptions.includes("name=rootless")) {
    throw new Error("identité/rootless du daemon non prouvée");
  }
  return { engineId, dockerRootDir: resolve(dockerRootDir) };
}

function assertPrivateDirectory(path) {
  const info = lstatSync(path);
  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) !== 0 ||
      (typeof process.getuid === "function" && info.uid !== process.getuid())) {
    throw new Error("répertoire epoch non privé");
  }
}

export function publishDockerEpoch(env) {
  if (env === undefined) env = process.env;
  const config = validatePublisherEnvironment(env);
  const docker = env.BOBY_DOCKER_BIN?.trim() || "docker";
  const result = spawnSync(docker, [
    "info", "--format", "{{json .ID}}|{{json .DockerRootDir}}|{{json .SecurityOptions}}",
  ], {
    encoding: "utf8",
    timeout: 15_000,
    env: {
      PATH: env.PATH || "/home/ubuntu/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      HOME: env.HOME || "/home/ubuntu",
      DOCKER_HOST: config.dockerHost,
      ...(env.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: env.XDG_RUNTIME_DIR } : {}),
    },
  });
  if (result.status !== 0 || result.signal || result.error) {
    throw new Error(`docker info epoch impossible (${result.signal || result.error?.message || result.status})`);
  }
  const info = parseInfo(result.stdout || "");
  if (info.dockerRootDir !== config.dataRoot) throw new Error("data-root Docker inattendu");

  const root = dirname(config.epochFile);
  assertPrivateDirectory(root);
  const epoch = {
    version: 1,
    invocation_id: config.invocationId,
    engine_id: info.engineId,
    docker_root_dir: info.dockerRootDir,
    endpoint_sha256: endpointSha256(config.dockerHost),
  };
  const temporary = `${config.epochFile}.${randomBytes(8).toString("hex")}.tmp`;
  const fd = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(fd, `${JSON.stringify(epoch)}\n`, "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, config.epochFile);
  chmodSync(config.epochFile, 0o600);
  const dirFd = openSync(root, "r");
  try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
  return epoch;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try {
    const epoch = publishDockerEpoch();
    process.stdout.write(`boby-docker epoch ready ${epoch.invocation_id}\n`);
  } catch (error) {
    process.stderr.write(`publish-docker-epoch: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
