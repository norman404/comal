import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runCommand } from "./go.ts";
import { print } from "./output.ts";
import { MINERVA } from "./project.ts";

export const TEMPLATE = {
  BUN_HONO: "bun-hono",
} as const;

export type Template = (typeof TEMPLATE)[keyof typeof TEMPLATE];

export const PART = {
  BASE: "base",
  MINERVA: "minerva",
  WORKER: "worker",
} as const;

export type Part = (typeof PART)[keyof typeof PART];

export interface InitOptions {
  target: string;
  template: Template;
  minerva: boolean;
  worker: boolean;
  link: boolean;
}

interface PackageIdentity {
  name: string;
  version: string;
}
const RENAMED: ReadonlyMap<string, string> = new Map([["_gitignore", ".gitignore"]]);
const VALID_NAME = /^[a-z0-9][a-z0-9._-]*$/;

const packageDir = fileURLToPath(new URL("..", import.meta.url));

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function comalPackage(): Promise<PackageIdentity> {
  const manifest: unknown = JSON.parse(await readFile(join(packageDir, "package.json"), "utf8"));
  const name = isRecord(manifest) ? manifest["name"] : undefined;
  const version = isRecord(manifest) ? manifest["version"] : undefined;
  if (typeof name !== "string" || typeof version !== "string") {
    throw new Error("the comal package.json has no name or version");
  }
  return { name, version };
}

async function goVersion(): Promise<string> {
  const result = await runCommand(["go", "env", "GOVERSION"], process.cwd(), process.env);
  const version = result.output.trim().replace(/^go/, "");
  if (result.exitCode !== 0 || !/^\d+\.\d+/.test(version)) {
    throw new Error("comal needs Go installed: go env GOVERSION failed");
  }
  return version;
}

async function localMinerva(): Promise<string> {
  const dir = resolve(await realpath(packageDir), "..", "minerva");
  const goMod = join(dir, "go.mod");
  if (!existsSync(goMod) || !(await readFile(goMod, "utf8")).startsWith("module " + MINERVA.MODULE + "\n")) {
    throw new Error("--link works from a comal checkout with the minerva checkout next to it, " + dir + " is not " + MINERVA.MODULE);
  }
  return dir;
}

export function partsFor(options: Pick<InitOptions, "minerva" | "worker">): Part[] {
  const parts: Part[] = [PART.BASE];
  if (options.minerva || options.worker) {
    parts.push(PART.MINERVA);
  }
  if (options.worker) {
    parts.push(PART.WORKER);
  }
  return parts;
}

function fill(text: string, values: ReadonlyMap<string, string>): string {
  let filled = text;
  for (const [placeholder, value] of values) {
    filled = filled.replaceAll(placeholder, value);
  }
  return filled;
}

function mergeManifest(current: unknown, extra: unknown): unknown {
  if (!isRecord(current) || !isRecord(extra)) {
    return extra;
  }
  const merged: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(extra)) {
    const existing = merged[key];
    merged[key] = isRecord(existing) && isRecord(value) ? { ...existing, ...value } : value;
  }
  return merged;
}

async function writeTemplateFile(target: string, content: string): Promise<void> {
  if (basename(target) === "package.json" && existsSync(target)) {
    const current: unknown = JSON.parse(await readFile(target, "utf8"));
    const extra: unknown = JSON.parse(content);
    await writeFile(target, JSON.stringify(mergeManifest(current, extra), null, 2) + "\n");
    return;
  }
  await writeFile(target, content);
}

async function copyTemplate(from: string, to: string, values: ReadonlyMap<string, string>): Promise<string[]> {
  const written: string[] = [];
  for (const entry of await readdir(from, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) {
      continue;
    }
    const source = join(entry.parentPath, entry.name);
    const relativePath = relative(from, source);
    const target = join(to, fill(dirname(relativePath), values), RENAMED.get(entry.name) ?? fill(entry.name, values));
    await mkdir(dirname(target), { recursive: true });
    await writeTemplateFile(target, fill(await readFile(source, "utf8"), values));
    written.push(relative(to, target));
  }
  return written;
}

export async function init(options: InitOptions): Promise<void> {
  const targetDir = resolve(process.cwd(), options.target);
  const name = basename(targetDir);
  if (!VALID_NAME.test(name)) {
    throw new Error(`"${name}" cannot be both a Go module and an npm package name, use lowercase letters, digits, dots, dashes or underscores`);
  }
  if (existsSync(targetDir) && (await readdir(targetDir)).length > 0) {
    throw new Error(targetDir + " already exists and is not empty");
  }
  const comal = await comalPackage();
  const minervaDir = options.link ? await localMinerva() : undefined;
  const values = new Map([
    ["__NAME__", name],
    ["__GO_VERSION__", await goVersion()],
    ["__MINERVA_VERSION__", MINERVA.VERSION],
    ["__COMAL_DEPENDENCY__", options.link ? "link:" + comal.name : "^" + comal.version],
  ]);
  const written = new Set<string>();
  for (const part of partsFor(options)) {
    for (const file of await copyTemplate(join(packageDir, "templates", options.template, part), targetDir, values)) {
      written.add(file);
    }
  }
  if (minervaDir !== undefined) {
    const goMod = join(targetDir, "go.mod");
    await writeFile(goMod, (await readFile(goMod, "utf8")) + "\nreplace " + MINERVA.MODULE + " => " + minervaDir + "\n");
  }
  for (const file of [...written].sort()) {
    print("comal", "created " + file);
  }
  const tidy = await runCommand(["go", "mod", "tidy"], targetDir, process.env);
  if (tidy.exitCode !== 0) {
    print("comal", "go mod tidy failed, run it yourself once minerva is reachable:");
    for (const line of tidy.output.split("\n").filter(Boolean)) {
      print("go", line);
    }
  }
  const next = ["cd " + options.target, options.link ? "bun link " + comal.name : "", "bun install", "bun run dev"].filter(Boolean);
  print("comal", "done, next: " + next.join(" && "));
}
