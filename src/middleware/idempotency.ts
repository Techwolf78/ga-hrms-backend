import crypto from "crypto";
import { NextFunction, Request, Response } from "express";
import { prisma } from "../config/prisma";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH"]);
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export async function idempotencyMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!MUTATING_METHODS.has(req.method)) {
    next();
    return;
  }

  const key = req.header("Idempotency-Key")?.trim();
  if (!key) {
    next();
    return;
  }

  // Scope key to authenticated user (or fallback to IP for unauthenticated endpoints)
  const userId =
    (req as Request & { user?: { userId?: string; id?: string } }).user?.userId ||
    (req as Request & { user?: { id?: string } }).user?.id ||
    req.ip ||
    "anonymous";

  const payloadHash = crypto
    .createHash("sha256")
    .update(JSON.stringify(req.body ?? {}))
    .digest("hex");

  try {
    const existing = await prisma.idempotencyKey.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey: key } },
    });

    if (existing) {
      if (existing.payloadHash !== payloadHash) {
        res.status(422).json({
          success: false,
          message: "Idempotency-Key reused with a different request payload.",
        });
        return;
      }

      if (existing.status === "IN_PROGRESS") {
        res.status(409).json({
          success: false,
          message: "Request is already in progress.",
        });
        return;
      }

      res.status(existing.statusCode ?? 200).json(existing.responseBody ?? { success: true });
      return;
    }

    await prisma.idempotencyKey.create({
      data: {
        userId,
        idempotencyKey: key,
        method: req.method,
        path: req.originalUrl,
        payloadHash,
        status: "IN_PROGRESS",
        expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
      },
    });
  } catch (err: unknown) {
    // Handle race condition where two identical requests arrive simultaneously
    const code = (err as { code?: string })?.code;
    if (code === "P2002") {
      res.status(409).json({
        success: false,
        message: "Request is already in progress.",
      });
      return;
    }
    next(err);
    return;
  }

  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    const statusCode = res.statusCode || 200;
    if (statusCode >= 500) {
      void prisma.idempotencyKey
        .delete({ where: { userId_idempotencyKey: { userId, idempotencyKey: key } } })
        .catch(() => undefined);
    } else {
      void prisma.idempotencyKey
        .update({
          where: { userId_idempotencyKey: { userId, idempotencyKey: key } },
          data: {
            status: "COMPLETED",
            statusCode,
            responseBody: body as object,
          },
        })
        .catch(() => undefined);
    }
    return originalJson(body);
  }) as Response["json"];

  res.on("close", () => {
    if (!res.writableEnded) {
      void prisma.idempotencyKey
        .delete({ where: { userId_idempotencyKey: { userId, idempotencyKey: key } } })
        .catch(() => undefined);
    }
  });

  next();
}

