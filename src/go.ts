import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { BUILD_KIND, type Env, type GoBuild, type Project } from "./project.ts";

export const BUILD_MODE = {
  DEV: "dev",
  RELEASE: "release",
} as const;

export type BuildMode = (typeof BUILD_MODE)[keyof typeof BUILD_MODE];

export interface CommandResult {
  exitCode: number | null;
  output: string;
}

export function runCommand(command: readonly string[], cwd: string, env: Env): Promise<CommandResult> {
  const [file, ...args] = command;
  if (file === undefined) {
    return Promise.reject(new Error("empty command"));
  }
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.once("error", reject);
    child.once("close", (exitCode) => resolve({ exitCode, output: Buffer.concat(chunks).toString("utf8") }));
  });
}

function buildCommand(build: GoBuild, mode: BuildMode): string[] {
  if (build.kind === BUILD_KIND.INSTALL) {
    return ["go", "install", build.target];
  }
  const stamp = mode === BUILD_MODE.DEV ? ["-buildvcs=false"] : [];
  return ["go", "build", ...stamp, "-o", build.binary, build.target];
}

export async function buildBinary(project: Project, build: GoBuild, env: Env, mode: BuildMode, onLine: (line: string) => void): Promise<boolean> {
  if (build.kind === BUILD_KIND.INSTALL && mode === BUILD_MODE.DEV && existsSync(build.binary)) {
    return true;
  }
  const buildEnv = build.kind === BUILD_KIND.INSTALL ? { ...env, GOBIN: dirname(build.binary) } : env;
  const result = await runCommand(buildCommand(build, mode), project.root, buildEnv);
  for (const line of result.output.split("\n").filter(Boolean)) {
    onLine(line);
  }
  return result.exitCode === 0;
}

export async function fingerprint(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

export async function localModuleDirs(root: string, env: Env): Promise<string[]> {
  const result = await runCommand(
    ["go", "list", "-m", "-f", "{{if .Replace}}{{if not .Replace.Version}}{{.Replace.Dir}}{{end}}{{end}}", "all"],
    root,
    env,
  );
  if (result.exitCode !== 0) {
    return [];
  }
  return result.output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
