import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { lstat, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectSocket, prepareSocket, SOCKET_STATE } from "./socket.ts";

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "sock-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function listen(path: string) {
  return Bun.serve({ unix: path, fetch: () => new Response("live") });
}

async function body(path: string): Promise<string> {
  const response = await fetch("http://js/", { unix: path });
  return response.text();
}

async function leaveStaleSocket(path: string): Promise<void> {
  const child = Bun.spawn(
    [process.execPath, "-e", "Bun.serve({ unix: process.env.SOCK, fetch: () => new Response('x') }); console.log('ready');"],
    { env: { ...process.env, SOCK: path }, stdout: "pipe" },
  );
  await child.stdout.getReader().read();
  child.kill("SIGKILL");
  await child.exited;
}

describe("prepareSocket", () => {
  // CASE: First boot on a fresh machine, neither the socket nor its directory exist
  // VALIDATES: The directory is created private to the user and a server can listen on the path
  it("should create a private directory when the socket path does not exist", async () => {
    // Arrange
    const path = join(dir, "run", "js.sock");

    // Act
    await prepareSocket(path);

    // Assert
    expect((await stat(join(dir, "run"))).mode & 0o777).toBe(0o700);
    const server = listen(path);
    expect(await body(path)).toBe("live");
    await server.stop(true);
  });

  // CASE: The previous JS process was killed with SIGKILL and left its socket file on disk
  // VALIDATES: The stale socket is removed so the new process binds instead of failing with address in use
  it("should remove the socket when no process is listening on it", async () => {
    // Arrange
    const path = join(dir, "js.sock");
    await leaveStaleSocket(path);
    expect((await lstat(path)).isSocket()).toBe(true);
    expect(() => listen(path)).toThrow();

    // Act
    await prepareSocket(path);

    // Assert
    const server = listen(path);
    expect(await body(path)).toBe("live");
    await server.stop(true);
  });

  // CASE: A second JS instance starts while the first one is still serving on the socket
  // VALIDATES: Startup refuses instead of unlinking the path out from under a live process
  it("should reject when another process is listening on the socket", async () => {
    // Arrange
    const path = join(dir, "js.sock");
    const running = listen(path);

    // Act
    const act = prepareSocket(path);

    // Assert
    expect(act).rejects.toThrow("already listening");
    await act.catch(() => undefined);
    expect(await body(path)).toBe("live");
    await running.stop(true);
  });

  // CASE: MINERVA_APP_SOCKET is misconfigured and points at a regular file
  // VALIDATES: The file is never deleted
  it("should reject and keep the file when the path is not a socket", async () => {
    // Arrange
    const path = join(dir, "package.json");
    await writeFile(path, "{}");

    // Act
    const act = prepareSocket(path);

    // Assert
    expect(act).rejects.toThrow("not a socket");
    await act.catch(() => undefined);
    expect(await readFile(path, "utf8")).toBe("{}");
  });
});

describe("inspectSocket", () => {
  // CASE: The CLI checks the sockets before starting, with one free path, one stale and one live
  // VALIDATES: Each state is told apart using only node:net, so the check also works under Node
  it("should tell absent, stale and live sockets apart", async () => {
    // Arrange
    const stale = join(dir, "stale.sock");
    const live = join(dir, "live.sock");
    await leaveStaleSocket(stale);
    const server = listen(live);

    // Act
    const states = [await inspectSocket(join(dir, "absent.sock")), await inspectSocket(stale), await inspectSocket(live)];

    // Assert
    expect(states).toEqual([SOCKET_STATE.ABSENT, SOCKET_STATE.STALE, SOCKET_STATE.LIVE]);
    await server.stop(true);
  });
});