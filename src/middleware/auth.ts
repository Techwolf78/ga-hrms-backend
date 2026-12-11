import { NextFunction, Request, Response } from "express";
import { UserRole } from "@prisma/client";
import { hasPermission, Permission } from "../config/permissions";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/apiError";
import { JwtPayload, verifyToken } from "../utils/jwt";

declare global {
  namespace Express {
    interface Request {
      user?: JwtPayload;
    }
  }
}

export async function authenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      throw new ApiError(401, "Missing or invalid Authorization header");
    }

    const token = authHeader.slice(7).trim();
    let payload: JwtPayload;
    try {
      payload = verifyToken(token);
    } catch {
      throw new ApiError(401, "Invalid or expired token");
    }

    const dbUser = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: {
        isActive: true,
        tokenVersion: true,
        role: true,
        employeeId: true,
        email: true,
      },
    });

    if (!dbUser || !dbUser.isActive) {
      throw new ApiError(401, "Account is inactive or no longer exists");
    }

    if (typeof payload.tv === "number" && dbUser.tokenVersion !== payload.tv) {
      throw new ApiError(401, "Session has been revoked or expired. Please sign in again.");
    }

    req.user = {
      userId: payload.userId,
      email: dbUser.email,
      role: dbUser.role,
      employeeId: dbUser.employeeId,
      tv: dbUser.tokenVersion,
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      throw new ApiError(401, "Authentication required");
    }
    if (!roles.includes(req.user.role)) {
      throw new ApiError(403, "Insufficient permissions");
    }
    next();
  };
}

export function requirePermission(permission: Permission) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      throw new ApiError(401, "Authentication required");
    }
    if (!hasPermission(req.user.role, permission)) {
      throw new ApiError(403, `Missing required permission: ${permission}`);
    }
    next();
  };
}

