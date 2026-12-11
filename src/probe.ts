import { request } from "node:http";
import { createConnection } from "node:net";
import type { ListenAddress } from "./project.ts";

export interface UnixTarget {
  socketPath: string;
  path: string;
}

export interface TcpTarget {
  address: ListenAddress;
  path: string;
}

export function responds(target: UnixTarget | TcpTarget, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const where = "socketPath" in target ? { socketPath: target.socketPath } : { host: target.address.host, port: target.address.port };
    const req = request({ ...where, path: target.path, method: "GET", timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 300);
    });
    req.once("timeout", () => req.destroy());
    req.once("error", () => resolve(false));
    req.end();
  });
}

export function portTaken(address: ListenAddress): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createConnection({ host: address.host, port: address.port });
    probe.once("connect", () => {
      probe.end();
      resolve(true);
    });
    probe.once("error", () => {
      probe.destroy();
      resolve(false);
    });
  });
}

export function connects(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createConnection({ path: socketPath });
    probe.once("connect", () => {
      probe.end();
      resolve(true);
    });
    probe.once("error", () => {
      probe.destroy();
      resolve(false);
    });
  });
}
