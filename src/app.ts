import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { env } from "./config/env";
import { prisma } from "./config/prisma";
import { errorHandler } from "./middleware/errorHandler";
import { authRouter } from "./modules/auth/auth.routes";
import { organizationRouter } from "./modules/organization/organization.routes";
import { employeesRouter } from "./modules/employees/employees.routes";
import { onboardingRouter } from "./modules/onboarding/onboarding.routes";
import { attendanceRouter } from "./modules/attendance/attendance.routes";
import { biometricRouter } from "./modules/attendance/biometric.routes";
import { leavesRouter } from "./modules/leaves/leaves.routes";
import { payrollRouter } from "./modules/payroll/payroll.routes";
import { appraisalsRouter } from "./modules/appraisals/appraisals.routes";
import { reportsRouter } from "./modules/reports/reports.routes";
import { systemRouter } from "./modules/system/system.routes";
import { outlookRouter } from "./modules/integrations/outlook.routes";
import { asyncHandler } from "./utils/asyncHandler";

export const app = express();

app.use(helmet());
app.use(
  cors({
    origin: env.CORS_ORIGIN.split(",").map((s) => s.trim()),
    credentials: true,
  })
);
app.use(express.json({ limit: "12mb" }));
app.use(morgan(env.NODE_ENV === "production" ? "combined" : "dev"));

app.get(
  "/health",
  asyncHandler(async (_req, res) => {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ success: true, status: "ok", timestamp: new Date().toISOString() });
  })
);

app.use("/api/auth", authRouter);
app.use("/api/organization", organizationRouter);
app.use("/api/employees", employeesRouter);
app.use("/api/onboarding", onboardingRouter);
app.use("/api/attendance", attendanceRouter);
app.use("/api/leaves", leavesRouter);
app.use("/api/payroll", payrollRouter);
app.use("/api/appraisals", appraisalsRouter);
app.use("/api/reports", reportsRouter);
app.use("/api/system", systemRouter);
app.use("/api/integrations/outlook", outlookRouter);
app.use("/rest_api", biometricRouter);

app.use((_req, res) => {
  res.status(404).json({ success: false, message: "Route not found" });
});

app.use(errorHandler);

