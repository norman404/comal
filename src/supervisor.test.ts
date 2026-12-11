import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSupervisor, type ServiceSpec, type Supervisor } from "./supervisor.ts";

interface FakeBehavior {
  readyAfterMs?: number;
  exitImmediatelyWith?: number;
  crashAfterMs?: number;
  ignoreSigterm?: boolean;
  printLines?: string[];
  readyTimeoutMs?: number;
}

interface Recorder {
  events: string[];
  output: string[];
  crashes: string[];
}

let dir = "";
let supervisor: Supervisor | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "supervisor-"));
});

afterEach(async () => {
  await supervisor?.stopAll();
  supervisor = undefined;
  await rm(dir, { recursive: true, force: true });
});

function marker(name: string): string {
  return join(dir, name + ".ready");
}

function fakeService(name: string, behavior: FakeBehavior = {}): ServiceSpec {
  const ready = JSON.stringify(marker(name));
  const script = [
    `process.on("exit", () => require("node:fs").rmSync(${ready}, { force: true }));`,
    behavior.ignoreSigterm ? 'process.on("SIGTERM", () => {});' : 'process.on("SIGTERM", () => process.exit(0));',
    ...(behavior.printLines ?? []).map((line) => `console.log(${JSON.stringify(line)});`),
    behavior.exitImmediatelyWith === undefined ? "" : `process.exit(${behavior.exitImmediatelyWith});`,
    `setTimeout(() => require("node:fs").writeFileSync(${ready}, "ok"), ${behavior.readyAfterMs ?? 0});`,
    behavior.crashAfterMs === undefined ? "" : `setTimeout(() => process.exit(3), ${behavior.crashAfterMs});`,
    "setInterval(() => {}, 1000);",
  ].join("\n");
  return {
    name,
    command: [process.execPath, "-e", script],
    cwd: dir,
    env: process.env,
    readyTimeoutMs: behavior.readyTimeoutMs ?? 3_000,
    isReady: async () => existsSync(marker(name)),
  };
}

function supervise(stopTimeoutMs = 2_000): Recorder {
  const recorder: Recorder = { events: [], output: [], crashes: [] };
  supervisor = createSupervisor(
    {
      onEvent: (event) => recorder.events.push(event.service + ":" + event.kind),
      onOutput: (service, line) => recorder.output.push(service + "|" + line),
      onCrash: (service, exitCode) => recorder.crashes.push(service + ":" + exitCode),
    },
    { stopTimeoutMs, pollIntervalMs: 20 },
  );
  return recorder;
}

function active(): Supervisor {
  if (!supervisor) {
    throw new Error("supervise() must run first");
  }
  return supervisor;
}

describe("supervisor", () => {
  // CASE: The JS server takes a while to boot and Go must not start before it is serving
  // VALIDATES: start resolves only once the service reports ready, so Go starts after JS is ready
  it("should start the next service only after the previous one is ready", async () => {
    // Arrange
    const recorder = supervise();
    let apiReadyWhenGoStarted = false;
    const api = fakeService("api", { readyAfterMs: 300 });
    const go = fakeService("go");
    const original = recorder.events.push.bind(recorder.events);
    recorder.events.push = (...items: string[]) => {
      if (items.includes("go:starting")) {
        apiReadyWhenGoStarted = existsSync(marker("api"));
      }
      return original(...items);
    };

    // Act
    await active().start(api);
    await active().start(go);

    // Assert
    expect(recorder.events).toEqual(["api:starting", "api:ready", "go:starting", "go:ready"]);
    expect(apiReadyWhenGoStarted).toBe(true);
  });

  // CASE: The developer presses Ctrl+C with the API and Go running
  // VALIDATES: Go stops first and the API last, the reverse of the start order
  it("should stop services in reverse start order when shutting down", async () => {
    // Arrange
    const recorder = supervise();
    await active().start(fakeService("api"));
    await active().start(fakeService("go"));
    recorder.events.length = 0;

    // Act
    await active().stopAll();

    // Assert
    expect(recorder.events).toEqual(["go:stopping", "go:exited", "api:stopping", "api:exited"]);
    expect(active().names()).toEqual([]);
  });

  // CASE: The API dies during boot, for example because an env var is missing
  // VALIDATES: start rejects naming the service and its exit code, and nothing is left registered
  it("should reject with the exit code when a service dies before becoming ready", async () => {
    // Arrange
    supervise();
    const api = fakeService("api", { exitImmediatelyWith: 1 });

    // Act
    const act = active().start(api);

    // Assert
    expect(act).rejects.toThrow("api exited with code 1 before becoming ready");
    await act.catch(() => undefined);
    expect(active().names()).toEqual([]);
  });

  // CASE: A service hangs during boot and never reports ready
  // VALIDATES: start gives up after the ready timeout and kills the hung process
  it("should kill the process and reject when it is not ready in time", async () => {
    // Arrange
    const recorder = supervise();
    const api = fakeService("api", { readyAfterMs: 10_000, readyTimeoutMs: 300 });

    // Act
    const act = active().start(api);

    // Assert
    expect(act).rejects.toThrow("api was not ready after 300ms");
    await act.catch(() => undefined);
    expect(recorder.events).toContain("api:exited");
  });

  // CASE: A service ignores SIGTERM when asked to stop
  // VALIDATES: The supervisor escalates to SIGKILL after the stop timeout instead of hanging forever
  it("should escalate to SIGKILL when a service ignores SIGTERM", async () => {
    // Arrange
    const recorder = supervise(200);
    await active().start(fakeService("go", { ignoreSigterm: true }));
    const started = Date.now();

    // Act
    await active().stopAll();

    // Assert
    const elapsed = Date.now() - started;
    expect(recorder.events).toContain("go:exited");
    expect(elapsed).toBeGreaterThanOrEqual(200);
    expect(elapsed).toBeLessThan(2_000);
  });

  // CASE: Go crashes while both services are serving
  // VALIDATES: The crash is reported with the service name and exit code, so dev mode can stop everything
  it("should report a crash when a running service exits on its own", async () => {
    // Arrange
    const recorder = supervise();
    await active().start(fakeService("api"));
    await active().start(fakeService("go", { crashAfterMs: 150 }));

    // Act
    await Bun.sleep(400);

    // Assert
    expect(recorder.crashes).toEqual(["go:3"]);
    expect(active().names()).toEqual(["api"]);
  });

  // CASE: The developer edits a Go file and the binary is rebuilt
  // VALIDATES: The old process exits before the new one starts, and Go stays last in the stop order
  it("should stop the old process before starting the new one when restarting", async () => {
    // Arrange
    const recorder = supervise();
    await active().start(fakeService("api"));
    await active().start(fakeService("go"));
    recorder.events.length = 0;

    // Act
    await active().restart(fakeService("go"));

    // Assert
    expect(recorder.events).toEqual(["go:stopping", "go:exited", "go:starting", "go:ready"]);
    expect(active().names()).toEqual(["api", "go"]);
  });

  // CASE: The developer presses Ctrl+C while the API is still booting
  // VALIDATES: The booting process is stopped too instead of being left orphaned, and start reports why it failed
  it("should stop a service that is still booting when shutting down", async () => {
    // Arrange
    const recorder = supervise();
    const booting = active().start(fakeService("api", { readyAfterMs: 5_000, readyTimeoutMs: 10_000 }));
    booting.catch(() => undefined);

    // Act
    await active().stopAll();

    // Assert
    expect(recorder.events).toContain("api:exited");
    expect(booting).rejects.toThrow("api was stopped before becoming ready");
    await booting.catch(() => undefined);
    expect(active().names()).toEqual([]);
  });

  // CASE: Ctrl+C lands while Go is being restarted after a rebuild
  // VALIDATES: The half-started Go is stopped before the running API, keeping Go-first shutdown order
  it("should stop a restarting service before the running ones when shutting down", async () => {
    // Arrange
    const recorder = supervise();
    await active().start(fakeService("api"));
    await active().start(fakeService("go"));
    const restarting = active().restart(fakeService("go", { readyAfterMs: 5_000, readyTimeoutMs: 10_000 }));
    restarting.catch(() => undefined);
    while (recorder.events.filter((event) => event === "go:starting").length < 2) {
      await Bun.sleep(10);
    }
    recorder.events.length = 0;

    // Act
    await active().stopAll();

    // Assert
    expect(recorder.events).toEqual(["go:stopping", "go:exited", "api:stopping", "api:exited"]);
    expect(restarting).rejects.toThrow("go was stopped before becoming ready");
    await restarting.catch(() => undefined);
  });

  // CASE: The dev process exits abruptly while the API is booting and only the exit hook can react
  // VALIDATES: signalAll also reaches the booting process
  it("should signal a booting service when signalling everything", async () => {
    // Arrange
    const recorder = supervise();
    const booting = active().start(fakeService("api", { readyAfterMs: 5_000, readyTimeoutMs: 10_000 }));
    booting.catch(() => undefined);

    // Act
    active().signalAll("SIGTERM");
    await booting.catch(() => undefined);

    // Assert
    expect(recorder.events).toContain("api:exited");
  });

  // CASE: A debounced rebuild fires after shutdown already began
  // VALIDATES: No new process is spawned once the supervisor is shutting down
  it("should refuse to start services once shutdown began", async () => {
    // Arrange
    const recorder = supervise();
    await active().start(fakeService("api"));
    await active().stopAll();

    // Act
    const act = active().restart(fakeService("go"));

    // Assert
    expect(act).rejects.toThrow("shutting down");
    await act.catch(() => undefined);
    expect(recorder.events).not.toContain("go:starting");
  });

  // CASE: A service prints several log lines
  // VALIDATES: Every line reaches the output hook tagged with its service, without partial lines
  it("should forward each output line tagged with the service name", async () => {
    // Arrange
    const recorder = supervise();

    // Act
    await active().start(fakeService("api", { printLines: ["line one", "line two"], readyAfterMs: 100 }));

    // Assert
    expect(recorder.output).toEqual(["api|line one", "api|line two"]);
  });

  // CASE: The JS command is a shell wrapper that starts the real server as a child, like sh -c or nest start --watch
  // VALIDATES: Stopping the service also stops the grandchild instead of leaving it orphaned with the socket open
  it("should stop the whole process group when the service is a shell wrapper", async () => {
    // Arrange
    supervise();
    const pidFile = join(dir, "grandchild.pid");
    const grandchild = process.execPath + " -e 'require(\"node:fs\").writeFileSync(process.env.PID_FILE, String(process.pid)); setInterval(() => {}, 1000)'";
    const wrapper: ServiceSpec = {
      name: "js",
      command: ["/bin/sh", "-c", grandchild + " & wait"],
      cwd: dir,
      env: { ...process.env, PID_FILE: pidFile },
      readyTimeoutMs: 3_000,
      isReady: async () => existsSync(pidFile),
    };
    await active().start(wrapper);
    const pid = Number(await readFile(pidFile, "utf8"));

    // Act
    await active().stopAll();

    // Assert
    expect(isAlive(pid)).toBe(false);
  });

  // CASE: The configured binary does not exist, for example the Go build output was deleted
  // VALIDATES: start rejects naming the service instead of hanging until the ready timeout
  it("should reject quickly when the command cannot be spawned", async () => {
    // Arrange
    const recorder = supervise();
    const missing: ServiceSpec = { ...fakeService("worker"), command: [join(dir, "missing-binary")], readyTimeoutMs: 10_000 };
    const started = Date.now();

    // Act
    const act = active().start(missing);

    // Assert
    expect(act).rejects.toThrow("worker exited with code null before becoming ready");
    await act.catch(() => undefined);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(recorder.output.some((line) => line.startsWith("worker|") && line.includes("ENOENT"))).toBe(true);
  });
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
