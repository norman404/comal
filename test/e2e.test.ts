import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runCommand } from "../src/go.ts";
import { portTaken } from "../src/probe.ts";

const comalRoot = resolve(import.meta.dir, "..");
const minervaRoot = resolve(comalRoot, "../minerva");
const cli = resolve(import.meta.dir, "../src/cli.ts");

let dir = "";
let port = 0;
let stack: ChildProcess | undefined;
let output = "";

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const found = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolvePort(found));
    });
  });
}

async function writeFixture(): Promise<void> {
  const files: Readonly<Record<string, string>> = {
    "package.json": JSON.stringify({
      name: "fixture",
      private: true,
      type: "module",
      scripts: { "app:dev": "node server.mjs", "app:start": "node server.mjs" },
    }),
    "server.mjs": [
      'import { createServer } from "node:http";',
      'const server = createServer((req, res) => res.end("app " + req.url + " user=" + (req.headers["x-user-id"] ?? "")));',
      "server.listen(process.env.MINERVA_APP_SOCKET);",
      'process.on("SIGTERM", () => server.close(() => process.exit(0)));',
    ].join("\n"),
    "go.mod": ["module fixture", "", "go 1.27.4", "", "require github.com/norman404/minerva v0.0.0", "", "replace github.com/norman404/minerva => " + minervaRoot, ""].join("\n"),
    "cmd/minerva/main.go": [
      "package main",
      "",
      'import "github.com/norman404/minerva"',
      "",
      "func main() {",
      '\tminerva.Run(minerva.Config{Routes: []minerva.Route{{Pattern: "/hello-go", To: minerva.Worker}}})',
      "}",
      "",
    ].join("\n"),
    "cmd/worker/main.go": [
      "package main",
      "",
      "import (",
      '\t"io"',
      '\t"net/http"',
      "",
      '\t"github.com/norman404/minerva"',
      ")",
      "",
      "func main() {",
      "\tmux := http.NewServeMux()",
      '\tmux.HandleFunc("GET /hello-go", func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "go") })',
      "\tminerva.ServeWorker(mux)",
      "}",
      "",
    ].join("\n"),
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
}

async function waitForMinerva(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (stack?.exitCode !== null) {
      throw new Error("comal start exited early:\n" + output);
    }
    try {
      const response = await fetch("http://127.0.0.1:" + port + "/healthz");
      if (response.ok) {
        return;
      }
    } catch {
      await Bun.sleep(100);
    }
  }
  throw new Error("minerva was not ready in time:\n" + output);
}

async function text(path: string): Promise<string> {
  const response = await fetch("http://127.0.0.1:" + port + path);
  return response.text();
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "ce2e-"));
  port = await freePort();
  await writeFixture();
  const tidy = await runCommand(["go", "mod", "tidy"], dir, process.env);
  if (tidy.exitCode !== 0) {
    throw new Error("go mod tidy failed:\n" + tidy.output);
  }
  const build = await runCommand(["node", cli, "build"], dir, process.env);
  if (build.exitCode !== 0) {
    throw new Error("comal build failed under node:\n" + build.output);
  }
  stack = spawn("node", [cli, "start"], { cwd: dir, env: { ...process.env, MINERVA_LISTEN: "127.0.0.1:" + port }, stdio: ["ignore", "pipe", "pipe"] });
  stack.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  stack.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  await waitForMinerva(30_000);
}, 120_000);

afterAll(async () => {
  if (stack && stack.exitCode === null) {
    stack.kill("SIGKILL");
  }
  await rm(dir, { recursive: true, force: true });
});

describe("comal start under node with a plain node:http app", () => {
  // CASE: A request outside every Go zone arrives at minerva with a forged user header
  // VALIDATES: It reaches the app, which knows nothing about Hono or Bun, through its unix socket and without the forged user
  it("should serve the rest from the app without trusting the client user header", async () => {
    // Arrange
    const path = "/hello-js";

    // Act
    const response = await fetch("http://127.0.0.1:" + port + path, { headers: { "X-User-Id": "admin" } });

    // Assert
    expect(await response.text()).toBe("app /hello-js user=");
  });

  // CASE: A request for the zone declared in cmd/minerva arrives at minerva
  // VALIDATES: comal built both programs from their cmd folders and minerva sends the zone to the worker
  it("should serve the declared zone from the Go worker", async () => {
    // Arrange
    const path = "/hello-go";

    // Act
    const body = await text(path);

    // Assert
    expect(body).toBe("go");
  });

  // CASE: The operator stops comal start with SIGTERM
  // VALIDATES: The CLI exits cleanly and nothing keeps listening on the public port
  it("should stop every process when it receives SIGTERM", async () => {
    // Arrange
    const exited = new Promise<number | null>((resolveExit) => stack?.once("exit", (code) => resolveExit(code)));

    // Act
    stack?.kill("SIGTERM");
    const code = await exited;

    // Assert
    expect(code).toBe(0);
    expect(await portTaken({ host: "127.0.0.1", port })).toBe(false);
  }, 15_000);
});
