import { UserRole } from "@prisma/client";

export type Permission =
  | "org:read"
  | "org:write"
  | "employees:read"
  | "employees:write"
  | "auth:manage-users"
  | "auth:reset-password"
  | "appraisal:read"
  | "appraisal:write"
  | "appraisal:reopen"
  | "payroll:read"
  | "payroll:run"
  | "audit:read";

export const ROLE_PERMISSIONS: Record<UserRole, ReadonlySet<Permission>> = {
  SUPER_ADMIN: new Set<Permission>([
    "org:read",
    "org:write",
    "employees:read",
    "employees:write",
    "auth:manage-users",
    "auth:reset-password",
    "appraisal:read",
    "appraisal:write",
    "appraisal:reopen",
    "payroll:read",
    "payroll:run",
    "audit:read",
  ]),
  HR_ADMIN: new Set<Permission>([
    "org:read",
    "org:write",
    "employees:read",
    "employees:write",
    "auth:reset-password",
    "appraisal:read",
    "appraisal:write",
    "appraisal:reopen",
    "payroll:read",
    "payroll:run",
    "audit:read",
  ]),
  MANAGER: new Set<Permission>([
    "org:read",
    "employees:read",
    "appraisal:read",
    "appraisal:write",
  ]),
  EMPLOYEE: new Set<Permission>([
    "org:read",
    "employees:read",
    "appraisal:read",
  ]),
};

export function hasPermission(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}

