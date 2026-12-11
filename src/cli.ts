#!/usr/bin/env node
import { existsSync } from "node:fs";
import { join } from "node:path";
import { build, routes } from "./commands.ts";
import { messageOf } from "./errors.ts";
import { init, TEMPLATE } from "./init.ts";
import { print } from "./output.ts";
import { loadProject, type Project } from "./project.ts";
import { MODE, runStack } from "./stack.ts";

const COMMAND = {
  DEV: "dev",
  START: "start",
  BUILD: "build",
  ROUTES: "routes",
  INIT: "init",
} as const;

const FLAG = {
  WORKER: "--worker",
  MINERVA: "--minerva",
  LINK: "--link",
} as const;

const USAGE = [
  "usage: comal <command>",
  "  dev      run the app (app:dev), minerva and the worker when cmd/worker exists, rebuild on Go changes",
  "  start    run the app (app:start), minerva and the worker from the last build",
  "  build    build minerva and the worker, then run app:build when it exists",
  "  routes   print where minerva sends each route",
  "  init <dir> [--minerva] [--worker] [--link]",
  "           scaffold a bun + hono app; --minerva adds cmd/minerva to extend minerva in Go,",
  "           --worker adds cmd/worker for heavy endpoints, --link uses the local comal and minerva checkouts",
].join("\n");

async function project(): Promise<Project> {
  const root = process.cwd();
  const envFile = join(root, ".env");
  if (existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }
  return loadProject(root);
}

async function main(argv: readonly string[]): Promise<number | undefined> {
  const [command, ...rest] = argv;
  switch (command) {
    case COMMAND.DEV:
      await runStack(await project(), MODE.DEV);
      return undefined;
    case COMMAND.START:
      await runStack(await project(), MODE.START);
      return undefined;
    case COMMAND.BUILD:
      return (await build(await project())) ? 0 : 1;
    case COMMAND.ROUTES:
      return (await routes(await project())) ? 0 : 1;
    case COMMAND.INIT: {
      const target = rest.find((arg) => !arg.startsWith("--"));
      if (target === undefined) {
        console.error(USAGE);
        return 2;
      }
      await init({
        target,
        template: TEMPLATE.BUN_HONO,
        minerva: rest.includes(FLAG.MINERVA),
        worker: rest.includes(FLAG.WORKER),
        link: rest.includes(FLAG.LINK),
      });
      return 0;
    }
    default:
      console.error(USAGE);
      return command === undefined || command === "--help" || command === "-h" ? 0 : 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code !== undefined) {
      process.exitCode = code;
    }
  },
  (error: unknown) => {
    print("comal", messageOf(error));
    process.exitCode = 1;
  },
);
