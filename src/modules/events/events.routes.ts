import { Router, Request, Response } from "express";
import { authenticate } from "../../middleware/auth";
import { DataChangeEvent, eventBus } from "../../utils/eventBus";

export const eventsRouter = Router();

eventsRouter.get("/stream", authenticate, (req: Request, res: Response) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  res.write(`data: ${JSON.stringify({ type: "CONNECTED", timestamp: new Date().toISOString() })}\n\n`);

  const onChange = (event: DataChangeEvent) => {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  eventBus.on("change", onChange);

  const keepAlive = setInterval(() => {
    res.write(": keepalive\n\n");
  }, 25000);

  req.on("close", () => {
    clearInterval(keepAlive);
    eventBus.off("change", onChange);
  });
});

