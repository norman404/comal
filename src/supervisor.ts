import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { hasCode } from "./errors.ts";

export interface ServiceSpec {
  name: string;
  command: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  readyTimeoutMs: number;
  isReady(): Promise<boolean>;
}

export const SERVICE_EVENT = {
  STARTING: "starting",
  READY: "ready",
  STOPPING: "stopping",
  EXITED: "exited",
} as const;

export type ServiceEventKind = (typeof SERVICE_EVENT)[keyof typeof SERVICE_EVENT];

export interface ServiceEvent {
  kind: ServiceEventKind;
  service: string;
}

export interface SupervisorHooks {
  onEvent(event: ServiceEvent): void;
  onOutput(service: string, line: string): void;
  onCrash(service: string, exitCode: number | null): void;
}

export interface SupervisorOptions {
  stopTimeoutMs: number;
  pollIntervalMs: number;
}

export interface Supervisor {
  start(spec: ServiceSpec): Promise<void>;
  restart(spec: ServiceSpec): Promise<void>;
  stopAll(): Promise<void>;
  signalAll(signal: NodeJS.Signals): void;
  names(): string[];
}

interface RunningService {
  spec: ServiceSpec;
  child: ChildProcess;
  exited: Promise<number | null>;
  done: boolean;
  exitCode: number | null;
  stopping: boolean;
  termination: Promise<void> | undefined;
}

async function pipeLines(stream: NodeJS.ReadableStream | null, emit: (line: string) => void): Promise<void> {
  if (!stream) {
    return;
  }
  const decoder = new TextDecoder();
  let pending = "";
  try {
    for await (const chunk of stream) {
      const piece: unknown = chunk;
      pending += piece instanceof Uint8Array ? decoder.decode(piece, { stream: true }) : String(piece);
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        emit(line);
      }
    }
  } catch (error) {
    if (!hasCode(error, "ERR_STREAM_PREMATURE_CLOSE")) {
      throw error;
    }
  }
  if (pending !== "") {
    emit(pending);
  }
}

function signalGroup(service: RunningService, signal: NodeJS.Signals): void {
  const pid = service.child.pid;
  if (pid === undefined) {
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (!hasCode(error, "ESRCH")) {
      throw error;
    }
  }
}

function groupAlive(service: RunningService): boolean {
  const pid = service.child.pid;
  if (pid === undefined) {
    return false;
  }
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return hasCode(error, "EPERM");
  }
}

export function createSupervisor(hooks: SupervisorHooks, options: SupervisorOptions): Supervisor {
  const running: RunningService[] = [];
  const booting = new Set<RunningService>();
  let closed = false;

  function assertOpen(name: string): void {
    if (closed) {
      throw new Error(`cannot start ${name}: the supervisor is shutting down`);
    }
  }

  function spawnService(spec: ServiceSpec): RunningService {
    const [file, ...args] = spec.command;
    if (file === undefined) {
      throw new Error(`${spec.name} has an empty command`);
    }
    hooks.onEvent({ kind: SERVICE_EVENT.STARTING, service: spec.name });
    const child = spawn(file, args, {
      cwd: spec.cwd,
      env: spec.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const exited = new Promise<number | null>((resolve) => {
      child.once("exit", (code) => resolve(code));
      child.once("error", (error) => {
        if (child.pid === undefined) {
          hooks.onOutput(spec.name, error.message);
          resolve(null);
        }
      });
    });
    const service: RunningService = { spec, child, exited, done: false, exitCode: null, stopping: false, termination: undefined };
    void pipeLines(child.stdout, (line) => hooks.onOutput(spec.name, line));
    void pipeLines(child.stderr, (line) => hooks.onOutput(spec.name, line));
    void exited.then((exitCode) => {
      service.done = true;
      service.exitCode = exitCode;
      hooks.onEvent({ kind: SERVICE_EVENT.EXITED, service: spec.name });
      if (!service.stopping && running.includes(service)) {
        running.splice(running.indexOf(service), 1);
        hooks.onCrash(spec.name, exitCode);
      }
    });
    return service;
  }

  async function waitUntilReady(service: RunningService): Promise<void> {
    const { spec } = service;
    const deadline = Date.now() + spec.readyTimeoutMs;
    while (Date.now() < deadline) {
      if (service.stopping) {
        throw new Error(`${spec.name} was stopped before becoming ready`);
      }
      if (service.done) {
        throw new Error(`${spec.name} exited with code ${service.exitCode} before becoming ready`);
      }
      if (await spec.isReady()) {
        return;
      }
      await sleep(options.pollIntervalMs);
    }
    throw new Error(`${spec.name} was not ready after ${spec.readyTimeoutMs}ms`);
  }

  function terminate(service: RunningService): Promise<void> {
    service.stopping = true;
    service.termination ??= stopProcess(service);
    return service.termination;
  }

  async function stopProcess(service: RunningService): Promise<void> {
    if (service.done && !groupAlive(service)) {
      return;
    }
    if (!service.done) {
      hooks.onEvent({ kind: SERVICE_EVENT.STOPPING, service: service.spec.name });
    }
    signalGroup(service, "SIGTERM");
    const deadline = Date.now() + options.stopTimeoutMs;
    while (Date.now() < deadline && (!service.done || groupAlive(service))) {
      await sleep(options.pollIntervalMs);
    }
    if (!service.done || groupAlive(service)) {
      signalGroup(service, "SIGKILL");
    }
    await service.exited;
  }

  async function launch(spec: ServiceSpec): Promise<RunningService> {
    assertOpen(spec.name);
    const service = spawnService(spec);
    booting.add(service);
    try {
      await waitUntilReady(service);
      if (service.stopping) {
        throw new Error(`${spec.name} was stopped before becoming ready`);
      }
    } catch (error) {
      await terminate(service);
      throw error;
    } finally {
      booting.delete(service);
    }
    hooks.onEvent({ kind: SERVICE_EVENT.READY, service: spec.name });
    return service;
  }

  function isKnown(name: string): boolean {
    return [...booting, ...running].some((service) => service.spec.name === name);
  }

  return {
    async start(spec) {
      if (isKnown(spec.name)) {
        throw new Error(`${spec.name} is already running`);
      }
      running.push(await launch(spec));
    },

    async restart(spec) {
      assertOpen(spec.name);
      const current = running.find((service) => service.spec.name === spec.name);
      if (current) {
        running.splice(running.indexOf(current), 1);
        await terminate(current);
      }
      running.push(await launch(spec));
    },

    async stopAll() {
      closed = true;
      await Promise.all([...booting].map((service) => terminate(service)));
      for (let service = running.pop(); service; service = running.pop()) {
        await terminate(service);
      }
    },

    signalAll(signal) {
      closed = true;
      for (const service of [...booting, ...running]) {
        service.stopping = true;
        signalGroup(service, signal);
      }
    },

    names() {
      return running.map((service) => service.spec.name);
    },
  };
}
