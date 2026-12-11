import type { Server } from "bun";

const SOCKET_ENV = "MINERVA_APP_SOCKET";

type Env = Readonly<Record<string, string | undefined>>;

export interface ServerBindings {
  server: Server<undefined>;
}

export interface FetchApp {
  fetch(request: Request, bindings: ServerBindings): Response | Promise<Response>;
}

function log(fields: Readonly<Record<string, unknown>>): void {
  console.log(JSON.stringify({ level: "info", ...fields }));
}

export function socketPath(env: Env = process.env): string {
  const socket = env[SOCKET_ENV];
  if (socket === undefined || socket === "") {
    throw new Error(`${SOCKET_ENV} is required: start the app with "bun run dev" or "bun run start"`);
  }
  return socket;
}

export function serve(app: FetchApp, socket: string = socketPath()): Server<undefined> {
  const server = Bun.serve({ unix: socket, fetch: (request, bunServer: Server<undefined>) => app.fetch(request, { server: bunServer }) });
  log({ msg: "app listening", socket });

  async function shutdown(signal: string): Promise<void> {
    log({ msg: "shutting down", signal });
    await server.stop();
    process.exit(0);
  }

  process.once("SIGINT", (signal) => void shutdown(signal));
  process.once("SIGTERM", (signal) => void shutdown(signal));
  return server;
}
