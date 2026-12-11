import { afterEach, describe, expect, it } from "bun:test";
import { serveOnUnixSocket, type UnixServer } from "./testing.ts";

let server: UnixServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe("serveOnUnixSocket", () => {
  // CASE: A test serves a Hono-like app object, whose fetch takes bindings with the Bun server
  // VALIDATES: The app receives the public Host as its url and the Bun server in its bindings
  it("should pass the Bun server in the bindings when given an app object", async () => {
    // Arrange
    const app = {
      fetch: (request: Request, bindings: { server: unknown }) => Response.json({ url: request.url, hasServer: bindings.server !== undefined }),
    };
    server = await serveOnUnixSocket(app, "http://app.example.com");

    // Act
    const response = await server.request("/probe");

    // Assert
    expect(await response.json()).toEqual({ url: "http://app.example.com/probe", hasServer: true });
  });

  // CASE: A test serves a plain fetch function, as any non-Hono framework on Bun would
  // VALIDATES: The function answers through the unix socket unchanged
  it("should serve a plain fetch function when given one", async () => {
    // Arrange
    server = await serveOnUnixSocket(() => new Response("plain"));

    // Act
    const response = await server.request("/");

    // Assert
    expect(await response.text()).toBe("plain");
  });
});
