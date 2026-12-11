import { describe, expect, it } from "bun:test";
import { socketPath } from "./server.ts";

describe("socketPath", () => {
  // CASE: The app is started by hand, without comal passing the socket minerva connects to
  // VALIDATES: The app refuses to start and names the variable it needs
  it("should throw naming MINERVA_APP_SOCKET when it is missing", () => {
    // Arrange
    const env = {};

    // Act
    const act = () => socketPath(env);

    // Assert
    expect(act).toThrow("MINERVA_APP_SOCKET is required");
  });

  // CASE: comal dev or comal start passes the socket of the app
  // VALIDATES: The app listens where minerva will connect
  it("should return the socket when MINERVA_APP_SOCKET is set", () => {
    // Arrange
    const env = { MINERVA_APP_SOCKET: "/srv/app/.comal/run/app.sock" };

    // Act
    const socket = socketPath(env);

    // Assert
    expect(socket).toBe("/srv/app/.comal/run/app.sock");
  });
});
