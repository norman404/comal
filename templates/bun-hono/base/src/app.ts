import { Hono } from "hono";
import { greeting } from "./routes/greeting.ts";

export function createApp(): Hono {
  const app = new Hono();
  app.get("/api/health", (c) => c.text("ok"));
  app.route("/api/greeting", greeting);
  return app;
}
