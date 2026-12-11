import { existsSync, watch, type FSWatcher } from "node:fs";
import { basename, sep } from "node:path";
import { messageOf } from "./errors.ts";
import { buildBinary, BUILD_MODE, fingerprint, localModuleDirs } from "./go.ts";
import { print } from "./output.ts";
import { connects, portTaken, responds } from "./probe.ts";
import { appCommand, BUILD_KIND, childEnv, goBuilds, SCRIPT, SERVICE, type Env, type GoBuild, type Project, type Service } from "./project.ts";
import { prepareSocket } from "./socket.ts";
import { createSupervisor, type ServiceSpec } from "./supervisor.ts";

export const MODE = {
  DEV: "dev",
  START: "start",
} as const;

export type Mode = (typeof MODE)[keyof typeof MODE];

const IGNORED_SEGMENTS: ReadonlySet<string> = new Set(["node_modules", ".comal", ".git"]);
const DEBOUNCE_MS = 300;

function ignored(filename: string): boolean {
  return filename.split(sep).some((segment) => IGNORED_SEGMENTS.has(segment));
}

function isGoSource(filename: string): boolean {
  const name = basename(filename);
  return (name.endsWith(".go") && !name.endsWith("_test.go")) || name === "go.mod" || name === "go.sum";
}

function appSpec(project: Project, mode: Mode, env: Env): ServiceSpec {
  return {
    name: SERVICE.APP,
    command: ["/bin/sh", "-c", appCommand(project, mode === MODE.DEV ? SCRIPT.DEV : SCRIPT.START)],
    cwd: project.root,
    env,
    readyTimeoutMs: 30_000,
    isReady: () => connects(project.sockets.app),
  };
}

function binarySpec(project: Project, build: GoBuild, env: Env): ServiceSpec {
  return {
    name: build.service,
    command: [build.binary],
    cwd: project.root,
    env,
    readyTimeoutMs: 15_000,
    isReady: () =>
      build.service === SERVICE.WORKER
        ? responds({ socketPath: project.sockets.worker, path: "/healthz" })
        : responds({ address: project.listenAddress, path: "/healthz" }),
  };
}

async function prepareSockets(project: Project): Promise<void> {
  const sockets = project.worker ? [project.sockets.app, project.sockets.worker] : [project.sockets.app];
  for (const socket of sockets) {
    await prepareSocket(socket);
  }
  if (await portTaken(project.listenAddress)) {
    throw new Error("something is already listening on " + project.listen + ", stop it first");
  }
}

function describe(project: Project): string {
  const minerva = project.minerva.kind === BUILD_KIND.LOCAL ? "minerva from " + project.minerva.target : "standard minerva, every route goes to the app";
  const worker = project.worker ? "worker from " + project.worker.target : "no worker";
  return minerva + ", " + worker;
}

export async function runStack(project: Project, mode: Mode): Promise<void> {
  const env = childEnv(project);
  const builds = goBuilds(project);
  const specs = new Map<Service, ServiceSpec>([
    [SERVICE.APP, appSpec(project, mode, env)],
    ...builds.map((build): [Service, ServiceSpec] => [build.service, binarySpec(project, build, env)]),
  ]);
  const fingerprints = new Map<Service, string>();
  let watchers: FSWatcher[] = [];
  let shuttingDown = false;
  let rebuildTimer: ReturnType<typeof setTimeout> | undefined;
  let rebuilding = false;
  let rebuildPending = false;

  const supervisor = createSupervisor(
    {
      onEvent: (event) => print("comal", event.service + " " + event.kind),
      onOutput: (service, line) => print(service, line),
      onCrash: (service, exitCode) => {
        if (mode === MODE.DEV && service !== SERVICE.APP) {
          print("comal", service + " exited with code " + exitCode + ", the rest keeps running; save a Go file to start it again");
          return;
        }
        print("comal", service + " exited with code " + exitCode + ", stopping everything");
        void shutdown(1);
      },
    },
    { stopTimeoutMs: 5_000, pollIntervalMs: 100 },
  );

  function spec(service: Service): ServiceSpec {
    const found = specs.get(service);
    if (found === undefined) {
      throw new Error("no service named " + service);
    }
    return found;
  }

  async function shutdown(exitCode: number): Promise<void> {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    clearTimeout(rebuildTimer);
    for (const watcher of watchers) {
      watcher.close();
    }
    await supervisor.stopAll();
    process.exit(exitCode);
  }

  async function buildAll(): Promise<boolean> {
    const results = await Promise.all(builds.map((build) => buildBinary(project, build, env, BUILD_MODE.DEV, (line) => print("go", line))));
    return results.every(Boolean);
  }

  async function restartChanged(): Promise<void> {
    const running = supervisor.names();
    const restarted: Service[] = [];
    for (const build of builds) {
      const next = await fingerprint(build.binary);
      const changed = next !== fingerprints.get(build.service);
      fingerprints.set(build.service, next);
      if (!changed && running.includes(build.service)) {
        continue;
      }
      restarted.push(build.service);
      try {
        await supervisor.restart(spec(build.service));
      } catch (error) {
        if (!shuttingDown) {
          print("comal", messageOf(error));
        }
      }
    }
    if (restarted.length === 0) {
      print("comal", "binaries unchanged, everything keeps running");
    } else if (!restarted.includes(SERVICE.MINERVA)) {
      print("comal", "only the worker changed, minerva keeps its connections");
    }
  }

  async function rebuild(): Promise<void> {
    if (rebuilding) {
      rebuildPending = true;
      return;
    }
    rebuilding = true;
    print("comal", "go code changed, rebuilding");
    if (await buildAll()) {
      await restartChanged();
    } else {
      print("comal", "go build failed, the running binaries keep serving");
    }
    rebuilding = false;
    if (rebuildPending && !shuttingDown) {
      rebuildPending = false;
      void rebuild();
    }
  }

  function onChange(filename: string | null): void {
    if (shuttingDown || !filename || ignored(filename) || !isGoSource(filename)) {
      return;
    }
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => void rebuild(), DEBOUNCE_MS);
  }

  async function watchSources(): Promise<FSWatcher[]> {
    const dirs = [project.root, ...(await localModuleDirs(project.root, env))];
    return dirs.map((dir) => watch(dir, { recursive: true }, (_event, filename) => onChange(filename)));
  }

  process.once("SIGINT", () => void shutdown(0));
  process.once("SIGTERM", () => void shutdown(0));
  process.once("exit", () => supervisor.signalAll("SIGTERM"));

  try {
    const app = spec(SERVICE.APP);
    await prepareSockets(project);
    if (mode === MODE.START) {
      for (const build of builds) {
        if (!existsSync(build.binary)) {
          throw new Error("no " + build.service + " binary at " + build.binary + ", run comal build first");
        }
      }
    }
    const built = mode === MODE.DEV ? buildAll() : Promise.resolve(true);
    await supervisor.start(app);
    if (!(await built)) {
      throw new Error("go build failed");
    }
    for (const build of builds) {
      fingerprints.set(build.service, await fingerprint(build.binary));
      await supervisor.start(spec(build.service));
    }
    if (mode === MODE.DEV) {
      watchers = await watchSources();
    }
    print("comal", "ready on http://" + project.listen + " with " + describe(project));
  } catch (error) {
    if (!shuttingDown) {
      print("comal", messageOf(error));
      await shutdown(1);
    }
  }
}
