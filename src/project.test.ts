import { describe, expect, it } from "bun:test";
import { appCommand, BUILD_KIND, childEnv, MINERVA, MINERVA_PACKAGE, parseProject, SCRIPT, type Layout, type ProjectSource } from "./project.ts";

const SCRIPTS = { scripts: { "app:dev": "bun --watch src/index.ts", "app:start": "bun src/index.ts" } };
const BUN_ONLY: Layout = { goMod: true, worker: false, minerva: false };

function source(overrides: Partial<ProjectSource> = {}): ProjectSource {
  return { root: "/srv/app", packageJson: SCRIPTS, env: {}, platform: "darwin", layout: BUN_ONLY, ...overrides };
}

describe("parseProject", () => {
  // CASE: A Bun app with a go.mod and no cmd folder, the first scenario of comal init
  // VALIDATES: Everything falls back to the defaults, there is no worker and the standard minerva is built from the module
  it("should run the standard minerva without a worker when there is no cmd folder", () => {
    // Arrange
    const input = source();

    // Act
    const project = parseProject(input);

    // Assert
    expect(project).toEqual({
      root: "/srv/app",
      listen: "127.0.0.1:8080",
      listenAddress: { host: "127.0.0.1", port: 8080 },
      binDir: "/srv/app/.comal/bin",
      scripts: { dev: "bun --watch src/index.ts", start: "bun src/index.ts", build: undefined },
      sockets: { app: "/srv/app/.comal/run/app.sock", worker: "/srv/app/.comal/run/worker.sock" },
      worker: undefined,
      minerva: { service: "minerva", kind: BUILD_KIND.MODULE, target: MINERVA_PACKAGE, binary: "/srv/app/.comal/bin/minerva" },
    });
  });

  // CASE: The project folders change which Go programs exist
  // VALIDATES: cmd/minerva replaces the standard minerva, cmd/worker adds a worker and no go.mod installs the minerva version comal pins
  it.each([
    {
      label: "cmd/minerva and cmd/worker exist",
      layout: { goMod: true, worker: true, minerva: true },
      minerva: { kind: BUILD_KIND.LOCAL, target: "./cmd/minerva" },
      worker: { service: "worker", kind: BUILD_KIND.LOCAL, target: "./cmd/worker", binary: "/srv/app/.comal/bin/worker" },
    },
    {
      label: "only cmd/minerva exists",
      layout: { goMod: true, worker: false, minerva: true },
      minerva: { kind: BUILD_KIND.LOCAL, target: "./cmd/minerva" },
      worker: undefined,
    },
    {
      label: "there is no go.mod",
      layout: { goMod: false, worker: false, minerva: false },
      minerva: { kind: BUILD_KIND.INSTALL, target: MINERVA_PACKAGE + "@" + MINERVA.VERSION, binary: "/srv/app/.comal/bin/minerva@" + MINERVA.VERSION + "/minerva" },
      worker: undefined,
    },
  ])("should pick the Go programs when $label", ({ layout, minerva, worker }) => {
    // Arrange
    const input = source({ layout });

    // Act
    const project = parseProject(input);

    // Assert
    expect(project.minerva).toMatchObject(minerva);
    expect(project.worker).toEqual(worker);
  });

  // CASE: A deployment moves the public port and the sockets through the minerva variables
  // VALIDATES: The environment wins and relative sockets resolve under the project
  it("should take the listen address and sockets from the environment", () => {
    // Arrange
    const env = { MINERVA_LISTEN: "0.0.0.0:9000", MINERVA_APP_SOCKET: "run/a.sock", MINERVA_WORKER_SOCKET: "/tmp/w.sock" };

    // Act
    const project = parseProject(source({ env }));

    // Assert
    expect(project.listen).toBe("0.0.0.0:9000");
    expect(project.listenAddress).toEqual({ host: "0.0.0.0", port: 9000 });
    expect(project.sockets).toEqual({ app: "/srv/app/run/a.sock", worker: "/tmp/w.sock" });
  });

  // CASE: MINERVA_LISTEN has no port, or the project lives so deep that the socket path passes the macOS limit
  // VALIDATES: comal refuses to start naming the variable to fix
  it.each([
    { label: "the listen address has no port", root: "/srv/app", env: { MINERVA_LISTEN: "localhost" }, mention: "MINERVA_LISTEN must look like 127.0.0.1:8080" },
    { label: "the app socket path is too long", root: "/srv/" + "x".repeat(100), env: {}, mention: "set MINERVA_APP_SOCKET to a shorter path" },
  ])("should reject the project when $label", ({ root, env, mention }) => {
    // Arrange
    const input = source({ root, env });

    // Act
    const act = () => parseProject(input);

    // Assert
    expect(act).toThrow(mention);
  });
});

describe("appCommand", () => {
  // CASE: comal dev runs in a project whose package.json has no app:dev script
  // VALIDATES: The error names the script and shows what it should contain
  it("should name the missing script when package.json does not have it", () => {
    // Arrange
    const project = parseProject(source({ packageJson: { scripts: {} } }));

    // Act
    const act = () => appCommand(project, SCRIPT.DEV);

    // Assert
    expect(act).toThrow('package.json needs a "app:dev" script that starts your app in watch mode');
  });
});

describe("childEnv", () => {
  // CASE: The shell that runs comal still exports a worker socket from another project and the app runs a local binary
  // VALIDATES: Without cmd/worker minerva sees no worker socket, and node_modules/.bin comes first in PATH like npm scripts
  it("should clear the worker socket and expose node_modules/.bin when there is no worker", () => {
    // Arrange
    const project = parseProject(source());
    const base = { PATH: "/usr/bin", MINERVA_WORKER_SOCKET: "/elsewhere/worker.sock" };

    // Act
    const env = childEnv(project, base);

    // Assert
    expect(env).toMatchObject({
      PATH: "/srv/app/node_modules/.bin:/usr/bin",
      MINERVA_LISTEN: "127.0.0.1:8080",
      MINERVA_APP_SOCKET: "/srv/app/.comal/run/app.sock",
      MINERVA_WORKER_SOCKET: "",
    });
  });

  // CASE: The project has cmd/worker
  // VALIDATES: minerva and the worker receive the same worker socket
  it("should pass the worker socket when there is a worker", () => {
    // Arrange
    const project = parseProject(source({ layout: { goMod: true, worker: true, minerva: true } }));

    // Act
    const env = childEnv(project, {});

    // Assert
    expect(env["MINERVA_WORKER_SOCKET"]).toBe("/srv/app/.comal/run/worker.sock");
  });
});
