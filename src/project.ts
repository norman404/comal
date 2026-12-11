import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";

export const MINERVA_ENV = {
  LISTEN: "MINERVA_LISTEN",
  APP_SOCKET: "MINERVA_APP_SOCKET",
  WORKER_SOCKET: "MINERVA_WORKER_SOCKET",
} as const;

export const SCRIPT = {
  DEV: "app:dev",
  START: "app:start",
  BUILD: "app:build",
} as const;

export type Script = (typeof SCRIPT)[keyof typeof SCRIPT];

export const SERVICE = {
  APP: "app",
  WORKER: "worker",
  MINERVA: "minerva",
} as const;

export type Service = (typeof SERVICE)[keyof typeof SERVICE];

export const LAYOUT = {
  GO_MOD: "go.mod",
  WORKER: "cmd/worker",
  MINERVA: "cmd/minerva",
} as const;

export const BUILD_KIND = {
  LOCAL: "local",
  MODULE: "module",
  INSTALL: "install",
} as const;

export type BuildKind = (typeof BUILD_KIND)[keyof typeof BUILD_KIND];

export const DEFAULTS = {
  LISTEN: "127.0.0.1:8080",
  OUT_DIR: ".comal",
  APP_SOCKET: ".comal/run/app.sock",
  WORKER_SOCKET: ".comal/run/worker.sock",
} as const;

export const MINERVA = {
  MODULE: "github.com/norman404/minerva",
  VERSION: "v0.1.0",
} as const;

export const MINERVA_PACKAGE = MINERVA.MODULE + "/cmd/minerva";

const SCRIPT_PURPOSE = {
  [SCRIPT.DEV]: 'starts your app in watch mode, like "bun --watch src/index.ts"',
  [SCRIPT.START]: 'starts your app in production, like "bun src/index.ts"',
  [SCRIPT.BUILD]: "builds your app for production",
} satisfies Record<Script, string>;

const SOCKET_PATH_LIMIT: Readonly<Record<string, number>> = { darwin: 103, linux: 107 };
const FALLBACK_SOCKET_PATH_LIMIT = 103;

export type Env = Readonly<Record<string, string | undefined>>;

export interface ListenAddress {
  host: string;
  port: number;
}

export interface Layout {
  goMod: boolean;
  worker: boolean;
  minerva: boolean;
}

export interface AppScripts {
  dev: string | undefined;
  start: string | undefined;
  build: string | undefined;
}

export interface Sockets {
  app: string;
  worker: string;
}

export interface GoBuild {
  service: Service;
  kind: BuildKind;
  target: string;
  binary: string;
}

export interface Project {
  root: string;
  listen: string;
  listenAddress: ListenAddress;
  binDir: string;
  scripts: AppScripts;
  sockets: Sockets;
  worker: GoBuild | undefined;
  minerva: GoBuild;
}

export interface ProjectSource {
  root: string;
  packageJson: unknown;
  env: Env;
  platform: string;
  layout: Layout;
}

type Fields = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fromEnv(env: Env, name: string): string | undefined {
  const value = env[name];
  return value === undefined || value === "" ? undefined : value;
}

function scriptOf(scripts: Fields, name: Script): string | undefined {
  const value = scripts[name];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

export function parseListen(address: string): ListenAddress | undefined {
  const separator = address.lastIndexOf(":");
  if (separator <= 0) {
    return undefined;
  }
  const port = Number(address.slice(separator + 1));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return undefined;
  }
  return { host: address.slice(0, separator), port };
}

function minervaBuild(layout: Layout, binDir: string): GoBuild {
  const binary = join(binDir, SERVICE.MINERVA);
  if (layout.minerva) {
    return { service: SERVICE.MINERVA, kind: BUILD_KIND.LOCAL, target: "./" + LAYOUT.MINERVA, binary };
  }
  if (layout.goMod) {
    return { service: SERVICE.MINERVA, kind: BUILD_KIND.MODULE, target: MINERVA_PACKAGE, binary };
  }
  return {
    service: SERVICE.MINERVA,
    kind: BUILD_KIND.INSTALL,
    target: MINERVA_PACKAGE + "@" + MINERVA.VERSION,
    binary: join(binDir, SERVICE.MINERVA + "@" + MINERVA.VERSION, SERVICE.MINERVA),
  };
}

export function parseProject(source: ProjectSource): Project {
  const { root, env, platform, layout } = source;
  const problems: string[] = [];
  const listen = fromEnv(env, MINERVA_ENV.LISTEN) ?? DEFAULTS.LISTEN;
  const listenAddress = parseListen(listen);
  if (!listenAddress) {
    problems.push(`${MINERVA_ENV.LISTEN} must look like 127.0.0.1:8080, got "${listen}"`);
  }
  const sockets: Sockets = {
    app: resolve(root, fromEnv(env, MINERVA_ENV.APP_SOCKET) ?? DEFAULTS.APP_SOCKET),
    worker: resolve(root, fromEnv(env, MINERVA_ENV.WORKER_SOCKET) ?? DEFAULTS.WORKER_SOCKET),
  };
  const limit = SOCKET_PATH_LIMIT[platform] ?? FALLBACK_SOCKET_PATH_LIMIT;
  const checked: ReadonlyArray<readonly [string, string]> = [
    [MINERVA_ENV.APP_SOCKET, sockets.app],
    ...(layout.worker ? [[MINERVA_ENV.WORKER_SOCKET, sockets.worker] as const] : []),
  ];
  for (const [name, path] of checked) {
    const bytes = Buffer.byteLength(path);
    if (bytes > limit) {
      problems.push(`the socket ${path} is ${bytes} bytes and ${platform} allows ${limit}, set ${name} to a shorter path`);
    }
  }
  if (problems.length > 0 || listenAddress === undefined) {
    throw new Error("cannot run this project:\n  - " + problems.join("\n  - "));
  }
  const scripts = isRecord(source.packageJson) && isRecord(source.packageJson["scripts"]) ? source.packageJson["scripts"] : {};
  const binDir = resolve(root, DEFAULTS.OUT_DIR, "bin");
  return {
    root,
    listen,
    listenAddress,
    binDir,
    scripts: { dev: scriptOf(scripts, SCRIPT.DEV), start: scriptOf(scripts, SCRIPT.START), build: scriptOf(scripts, SCRIPT.BUILD) },
    sockets,
    worker: layout.worker ? { service: SERVICE.WORKER, kind: BUILD_KIND.LOCAL, target: "./" + LAYOUT.WORKER, binary: join(binDir, SERVICE.WORKER) } : undefined,
    minerva: minervaBuild(layout, binDir),
  };
}

export async function loadProject(root: string, env: Env = process.env, platform: string = process.platform): Promise<Project> {
  const packageJson: unknown = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const layout: Layout = {
    goMod: existsSync(join(root, LAYOUT.GO_MOD)),
    worker: existsSync(join(root, LAYOUT.WORKER)),
    minerva: existsSync(join(root, LAYOUT.MINERVA)),
  };
  return parseProject({ root, packageJson, env, platform, layout });
}

export function goBuilds(project: Project): GoBuild[] {
  return project.worker ? [project.worker, project.minerva] : [project.minerva];
}

export function appCommand(project: Project, script: Script): string {
  const command = { [SCRIPT.DEV]: project.scripts.dev, [SCRIPT.START]: project.scripts.start, [SCRIPT.BUILD]: project.scripts.build }[script];
  if (command === undefined) {
    throw new Error(`package.json needs a "${script}" script that ${SCRIPT_PURPOSE[script]}`);
  }
  return command;
}

export function childEnv(project: Project, base: Env = process.env): Env {
  const bin = join(project.root, "node_modules", ".bin");
  const path = base["PATH"];
  return {
    ...base,
    PATH: path ? bin + delimiter + path : bin,
    [MINERVA_ENV.LISTEN]: project.listen,
    [MINERVA_ENV.APP_SOCKET]: project.sockets.app,
    [MINERVA_ENV.WORKER_SOCKET]: project.worker ? project.sockets.worker : "",
  };
}
