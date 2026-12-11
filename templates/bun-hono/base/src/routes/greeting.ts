import { Hono } from "hono";

export const greeting = new Hono().get("/", (c) => c.json({ message: "hola desde Hono" }));
