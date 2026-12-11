import type { Server } from "bun";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface ServerBindings {
  server: Server<undefined>;
}

export type FetchHandler = (request: Request, server: Server<undefined>) => Response | Promise<Response>;

export interface FetchApp {
  fetch(request: Request, bindings: ServerBindings): Response | Promise<Response>;
}

export type Fetchable = FetchHandler | FetchApp;

export interface UnixServer {
  path: string;
  request(route: string, init?: RequestInit): Promise<Response>;
  close(): Promise<void>;
}

function toFetchHandler(target: Fetchable): FetchHandler {
  return typeof target === "function" ? target : (request, server) => target.fetch(request, { server });
}

export async function serveOnUnixSocket(app: Fetchable, publicOrigin = "http://localhost:8080"): Promise<UnixServer> {
  const dir = await mkdtemp(join(tmpdir(), "comal-"));
  const path = join(dir, "app.sock");
  const server = Bun.serve({ unix: path, fetch: toFetchHandler(app) });
  return {
    path,
    request: (route, init) => fetch(publicOrigin + route, { ...init, unix: path }),
    close: async () => {
      await server.stop(true);
      await rm(dir, { recursive: true, force: true });
    },
  };
}
