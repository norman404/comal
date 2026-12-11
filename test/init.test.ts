import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runCommand } from "../src/go.ts";
import { MINERVA } from "../src/project.ts";

const cli = resolve(import.meta.dir, "../src/cli.ts");

const SCENARIO = {
  BUN: "bun-only",
  MINERVA: "with-minerva",
  WORKER: "with-worker",
} as const;

const FLAGS = {
  [SCENARIO.BUN]: [],
  [SCENARIO.MINERVA]: ["--minerva"],
  [SCENARIO.WORKER]: ["--worker"],
} satisfies Record<string, readonly string[]>;

let dir = "";

function app(name: string): string {
  return join(dir, name);
}

function present(name: string, paths: readonly string[]): boolean[] {
  return paths.map((path) => existsSync(join(app(name), path)));
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "cinit-"));
  const results = await Promise.all(
    Object.entries(FLAGS).map(([name, flags]) => runCommand(["node", cli, "init", name, "--link", ...flags], dir, process.env)),
  );
  for (const result of results) {
    if (result.exitCode !== 0) {
      throw new Error("comal init failed:\n" + result.output);
    }
  }
}, 120_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("comal init with the bun-hono template", () => {
  // CASE: A developer scaffolds an app without flags
  // VALIDATES: It is only the Bun app plus a go.mod that pins the standard minerva as a tool, with comal as a dev dependency and no comal key in package.json
  it("should scaffold only the Bun app when no flag is given", async () => {
    // Arrange
    const name = SCENARIO.BUN;

    // Act
    const manifest: unknown = JSON.parse(await readFile(join(app(name), "package.json"), "utf8"));
    const goMod = await readFile(join(app(name), "go.mod"), "utf8");

    // Assert
    expect(present(name, ["src/index.ts", ".gitignore", "cmd"])).toEqual([true, true, false]);
    expect(manifest).toMatchObject({ name, scripts: { "app:dev": expect.any(String), "app:start": expect.any(String), test: "bun test" }, devDependencies: { "@norman404/comal": "link:@norman404/comal" } });
    expect(manifest).not.toHaveProperty(["dependencies", "@norman404/comal"]);
    expect(manifest).not.toHaveProperty("comal");
    expect(goMod).toContain("tool github.com/norman404/minerva/cmd/minerva");
    expect(goMod).toContain("github.com/norman404/minerva " + MINERVA.VERSION);
  });

  // CASE: The Bun-only app asks where its routes go
  // VALIDATES: comal builds the standard minerva from the go.mod tool and it sends everything to the app
  it("should send every route to the app with the standard minerva", async () => {
    // Arrange
    const name = SCENARIO.BUN;

    // Act
    const routes = await runCommand(["node", cli, "routes"], app(name), process.env);

    // Assert
    expect(routes.exitCode).toBe(0);
    expect(routes.output.split("\n").filter(Boolean).at(-1)?.split(/\s+/)).toEqual(["*", "app", "-"]);
  }, 60_000);

  // CASE: A developer scaffolds with --minerva or --worker
  // VALIDATES: --minerva adds only the minerva config in Go, --worker adds the worker and the route that sends its zone there
  it.each([
    { name: SCENARIO.MINERVA, expected: [true, true, false, false, false] },
    { name: SCENARIO.WORKER, expected: [true, true, true, true, true] },
  ])("should add the Go folders of $name", ({ name, expected }) => {
    // Arrange
    const paths = ["cmd/minerva/main.go", "cmd/minerva/filters.go", "cmd/minerva/routes.go", "cmd/worker/main.go", "internal/hello/handler.go"];

    // Act
    const found = present(name, paths);

    // Assert
    expect(found).toEqual([...expected]);
  });

  // CASE: The scaffolded Go code is tested right away against the linked minerva checkout
  // VALIDATES: The template Go tests pass and package.json runs them next to bun test
  it.each([SCENARIO.MINERVA, SCENARIO.WORKER])("should pass go test in %s", async (name) => {
    // Arrange
    const manifest: unknown = JSON.parse(await readFile(join(app(name), "package.json"), "utf8"));

    // Act
    const test = await runCommand(["go", "test", "./..."], app(name), process.env);

    // Assert
    expect(manifest).toMatchObject({ scripts: { test: "bun test && go test ./..." } });
    expect(test.exitCode).toBe(0);
  }, 120_000);
});
