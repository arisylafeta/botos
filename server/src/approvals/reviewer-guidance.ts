import { Hono } from "hono";

const gone = { error: "This endpoint has been removed.", code: "gone" };
export const createReviewerGuidanceRoutes = (..._a: unknown[]) =>
  new Hono().all("*", (c) => c.json(gone, 410));
