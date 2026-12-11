import { afterEach, describe, expect, it } from "bun:test";
import { serveOnUnixSocket, type UnixServer } from "@norman404/comal/testing";
import { createApp } from "./app.ts";

let server: UnixServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe("hono app behind minerva", () => {
  // CASE: minerva forwards a request for an app route over the unix socket
  // VALIDATES: Hono answers on a real unix socket listener
  it("should greet when the greeting route is called over the unix socket", async () => {
    // Arrange
    server = await serveOnUnixSocket(createApp());

    // Act
    const response = await server.request("/api/greeting");

    // Assert
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ message: "hola desde Hono" });
  });
});
