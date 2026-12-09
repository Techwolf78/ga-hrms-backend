import { Router, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { prisma } from "../../config/prisma";
import { authenticate, requirePermission } from "../../middleware/auth";
import { validate } from "../../middleware/validate";
import { ApiError } from "../../utils/apiError";
import { asyncHandler } from "../../utils/asyncHandler";
import { recordAuditLog } from "../../utils/audit";
import { signToken } from "../../utils/jwt";
import { hashPassword, verifyPassword } from "../../utils/password";
import {
  adminResetPasswordSchema,
  changePasswordSchema,
  loginSchema,
  updateUserRoleSchema,
  updateUserStatusSchema,
} from "./auth.schema";

export const authRouter = Router();

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes

const loginRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many login attempts from this IP. Please try again in a minute.",
  },
});

authRouter.post("/login", loginRateLimiter, validate({ body: loginSchema }), asyncHandler(async (req: Request, res: Response) => {
  const { email, password, rememberMe } = req.body;

  const user = await prisma.user.findUnique({
    where: { email: email.trim().toLowerCase() },
    include: {
      employee: {
        include: {
          department: true,
          designation: true,
        },
      },
    },
  });

  if (!user || !user.isActive) {
    throw new ApiError(401, "Invalid email or password");
  }

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    const remainingMinutes = Math.max(
      1,
      Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000)
    );
    throw new ApiError(
      423,
      `Account temporarily locked for ${remainingMinutes} minute(s) due to multiple failed attempts. Reset password or try again later.`
    );
  }

  const valid = await verifyPassword(password, user.passwordHash);
  if (!valid) {
    const nextAttempts = (user.failedLoginAttempts ?? 0) + 1;
    if (nextAttempts >= MAX_FAILED_ATTEMPTS) {
      await prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginAttempts: nextAttempts,
          lockedUntil: new Date(Date.now() + LOCKOUT_DURATION_MS),
        },
      });
      throw new ApiError(
        423,
        "Account temporarily locked for 15 minutes due to multiple failed attempts. Reset password or try again later."
      );
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { failedLoginAttempts: nextAttempts },
    });
    throw new ApiError(401, "Invalid email or password");
  }

  await prisma.user.update({
    where: { id: user.id },
    data: {
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastLoginAt: new Date(),
    },
  });

  const token = signToken(
    {
      userId: user.id,
      email: user.email,
      role: user.role,
      employeeId: user.employeeId,
    },
    rememberMe ? "30d" : "8h"
  );

  res.json({
    success: true,
    data: {
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        avatar: user.avatar ?? "",
        employeeId: user.employeeId,
        designation: user.employee?.designation.title,
        department: user.employee?.department.name,
      },
    },
  });
}));

authRouter.get("/me", authenticate, asyncHandler(async (req: Request, res: Response) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.userId },
    include: {
      employee: {
        include: {
          department: true,
          designation: true,
        },
      },
    },
  });

  if (!user) {
    throw new ApiError(404, "User not found");
  }

  res.json({
    success: true,
    data: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      avatar: user.avatar ?? "",
      employeeId: user.employeeId,
      designation: user.employee?.designation.title,
      department: user.employee?.department.name,
    },
  });
}));

authRouter.post("/logout", authenticate, asyncHandler(async (req: Request, res: Response) => {
  await recordAuditLog({
    req,
    action: "User Logout",
    module: "Authentication",
    recordId: req.user?.userId,
    details: `User ${req.user?.email} logged out`,
  });
  res.json({ success: true, data: { loggedOut: true } });
}));

authRouter.post(
  "/change-password",
  authenticate,
  validate({ body: changePasswordSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { currentPassword, newPassword } = req.body as {
      currentPassword: string;
      newPassword: string;
    };

    const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
    if (!user) {
      throw new ApiError(404, "User not found");
    }

    const valid = await verifyPassword(currentPassword, user.passwordHash);
    if (!valid) {
      throw new ApiError(400, "Current password is incorrect");
    }

    const passwordHash = await hashPassword(newPassword);
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash },
    });

    await recordAuditLog({
      req,
      action: "Password Changed",
      module: "Authentication",
      recordId: user.id,
      details: `User ${user.email} updated their password`,
    });

    res.json({ success: true, data: { updated: true } });
  })
);

authRouter.post(
  "/admin/reset-password",
  authenticate,
  requirePermission("auth:reset-password"),
  validate({ body: adminResetPasswordSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { userId, employeeId, newPassword } = req.body as {
      userId?: string;
      employeeId?: string;
      newPassword: string;
    };

    const targetUser = userId
      ? await prisma.user.findUnique({ where: { id: userId }, select: { id: true } })
      : await prisma.user.findUnique({ where: { employeeId: employeeId! }, select: { id: true } });

    if (!targetUser) {
      throw new ApiError(404, "No login account found for this employee");
    }

    const passwordHash = await hashPassword(newPassword);
    const updated = await prisma.user.update({
      where: { id: targetUser.id },
      data: {
        passwordHash,
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
      select: { id: true, email: true, name: true },
    });

    await recordAuditLog({
      req,
      action: "Admin Password Reset",
      module: "Authentication",
      recordId: updated.id,
      details: `Admin reset password for ${updated.email}`,
    });

    res.json({ success: true, data: updated });
  })
);

authRouter.get(
  "/users",
  authenticate,
  requirePermission("auth:manage-users"),
  asyncHandler(async (_req: Request, res: Response) => {
    const users = await prisma.user.findMany({
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        employeeId: true,
        lastLoginAt: true,
      },
    });
    res.json({ success: true, data: users });
  })
);

authRouter.patch(
  "/users/:id/role",
  authenticate,
  requirePermission("auth:manage-users"),
  validate({ body: updateUserRoleSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { role } = req.body;
    const updated = await prisma.user.update({
      where: { id },
      data: { role },
      select: { id: true, email: true, name: true, role: true, isActive: true },
    });

    await recordAuditLog({
      req,
      action: "User Role Updated",
      module: "Authentication",
      recordId: updated.id,
      details: `Updated ${updated.email} role to ${updated.role}`,
    });

    res.json({ success: true, data: updated });
  })
);

authRouter.patch(
  "/users/:id/status",
  authenticate,
  requirePermission("auth:manage-users"),
  validate({ body: updateUserStatusSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { isActive } = req.body as { isActive: boolean };
    const updated = await prisma.user.update({
      where: { id },
      data: { isActive },
      select: { id: true, email: true, name: true, role: true, isActive: true },
    });

    await recordAuditLog({
      req,
      action: "User Status Updated",
      module: "Authentication",
      recordId: updated.id,
      details: `${updated.isActive ? "Activated" : "Deactivated"} user ${updated.email}`,
    });

    res.json({ success: true, data: updated });
  })
);
