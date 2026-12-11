import { lstat, mkdir, unlink } from "node:fs/promises";
import { createConnection } from "node:net";
import { dirname } from "node:path";
import { hasCode } from "./errors.ts";

export const SOCKET_STATE = {
  ABSENT: "absent",
  STALE: "stale",
  LIVE: "live",
} as const;

export type SocketState = (typeof SOCKET_STATE)[keyof typeof SOCKET_STATE];

function acceptsConnections(path: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const probe = createConnection({ path });
    probe.once("connect", () => {
      probe.end();
      resolve(true);
    });
    probe.once("error", (error) => {
      probe.destroy();
      if (hasCode(error, "ECONNREFUSED")) {
        resolve(false);
        return;
      }
      reject(error);
    });
  });
}

export async function inspectSocket(path: string): Promise<SocketState> {
  try {
    const stats = await lstat(path);
    if (!stats.isSocket()) {
      throw new Error(`${path} exists and is not a socket, refusing to remove it`);
    }
  } catch (error) {
    if (hasCode(error, "ENOENT")) {
      return SOCKET_STATE.ABSENT;
    }
    throw error;
  }
  return (await acceptsConnections(path)) ? SOCKET_STATE.LIVE : SOCKET_STATE.STALE;
}

export async function prepareSocket(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const state = await inspectSocket(path);
  if (state === SOCKET_STATE.LIVE) {
    throw new Error(`another process is already listening on ${path}, stop it first`);
  }
  if (state === SOCKET_STATE.STALE) {
    await unlink(path);
  }
}