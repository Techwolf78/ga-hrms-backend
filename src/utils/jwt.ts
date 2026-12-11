import jwt, { SignOptions } from "jsonwebtoken";
import { UserRole } from "@prisma/client";
import { env } from "../config/env";

export interface JwtPayload {
  userId: string;
  email: string;
  role: UserRole;
  employeeId?: string | null;
  tv?: number;
}

export function signToken(
  payload: JwtPayload,
  expiresIn?: SignOptions["expiresIn"]
): string {
  const options: SignOptions = {
    expiresIn: expiresIn ?? (env.JWT_EXPIRES_IN as SignOptions["expiresIn"]),
  };
  return jwt.sign(payload, env.JWT_SECRET, options);
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, env.JWT_SECRET) as JwtPayload;
}

