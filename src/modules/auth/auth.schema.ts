import { z } from "zod";

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  rememberMe: z.boolean().optional(),
});

export const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(2),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8),
});

export const adminResetPasswordSchema = z
  .object({
    userId: z.string().min(1).optional(),
    employeeId: z.string().min(1).optional(),
    newPassword: z.string().min(8),
  })
  .refine((data) => Boolean(data.userId || data.employeeId), {
    message: "Either userId or employeeId is required",
  });

export const updateUserRoleSchema = z.object({
  role: z.enum(["SUPER_ADMIN", "HR_ADMIN", "MANAGER", "EMPLOYEE"]),
});

export const updateUserStatusSchema = z.object({
  isActive: z.boolean(),
});

export const verifyInviteQuerySchema = z.object({
  token: z.string().trim().min(16, "Invalid invitation link").max(256),
});

export const acceptInviteSchema = z.object({
  token: z.string().trim().min(16, "Invalid invitation link").max(256),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password is too long")
    .regex(/[A-Za-z]/, "Password must include at least one letter")
    .regex(/[0-9]/, "Password must include at least one number"),
});

