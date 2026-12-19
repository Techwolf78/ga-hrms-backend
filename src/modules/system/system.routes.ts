import { Router, Request, Response } from "express";
import { prisma } from "../../config/prisma";
import { ROLE_PERMISSIONS } from "../../config/permissions";
import { authenticate, requirePermission } from "../../middleware/auth";
import { asyncHandler } from "../../utils/asyncHandler";

export const systemRouter = Router();
systemRouter.use(authenticate);

systemRouter.get(
  "/audit-logs",
  requirePermission("audit:read"),
  asyncHandler(async (_req: Request, res: Response) => {
    const logs = await prisma.auditLog.findMany({
      orderBy: { timestamp: "desc" },
      take: 200,
    });
    res.json({ success: true, data: logs });
  })
);

systemRouter.get(
  "/notifications",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user?.userId;
    const notifications = await prisma.notificationItem.findMany({
      where: userId ? { OR: [{ userId }, { userId: null }] } : undefined,
      orderBy: { timestamp: "desc" },
      take: 50,
    });
    res.json({ success: true, data: notifications });
  })
);

systemRouter.patch(
  "/notifications/:id/read",
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const updated = await prisma.notificationItem.update({
      where: { id },
      data: { isRead: true },
    });
    res.json({ success: true, data: updated });
  })
);

systemRouter.post(
  "/notifications/read-all",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user?.userId;
    await prisma.notificationItem.updateMany({
      where: userId ? { OR: [{ userId }, { userId: null }] } : undefined,
      data: { isRead: true },
    });
    res.json({ success: true, data: { updated: true } });
  })
);

systemRouter.get(
  "/roles",
  asyncHandler(async (_req: Request, res: Response) => {
    const roles = Object.entries(ROLE_PERMISSIONS).map(([role, permissions]) => ({
      role,
      permissions,
    }));
    res.json({ success: true, data: roles });
  })
);

systemRouter.get(
  "/permissions",
  asyncHandler(async (_req: Request, res: Response) => {
    const allPermissions = Array.from(
      new Set(Object.values(ROLE_PERMISSIONS).flat())
    ).sort();
    res.json({ success: true, data: allPermissions });
  })
);

