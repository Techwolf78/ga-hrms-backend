import express from "express";
import compression from "compression";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { env } from "./config/env";
import { prisma } from "./config/prisma";
import { errorHandler } from "./middleware/errorHandler";
import { idempotencyMiddleware } from "./middleware/idempotency";
import { authRouter } from "./modules/auth/auth.routes";
import { organizationRouter } from "./modules/organization/organization.routes";
import { publicBrandingRouter } from "./modules/organization/publicBranding.routes";
import { employeesRouter } from "./modules/employees/employees.routes";
import { onboardingRouter } from "./modules/onboarding/onboarding.routes";
import { hrOfferRouter, publicOfferRouter } from "./modules/onboarding/offer.routes";
import { attendanceRouter } from "./modules/attendance/attendance.routes";
import { biometricRouter } from "./modules/attendance/biometric.routes";
import { leavesRouter } from "./modules/leaves/leaves.routes";
import { recruitmentRouter } from "./modules/recruitment/recruitment.routes";
import { payrollRouter } from "./modules/payroll/payroll.routes";
import { appraisalsRouter } from "./modules/appraisals/appraisals.routes";
import { reportsRouter } from "./modules/reports/reports.routes";
import { systemRouter } from "./modules/system/system.routes";
import { outlookRouter } from "./modules/integrations/outlook.routes";
import { eventsRouter } from "./modules/events/events.routes";
import { asyncHandler } from "./utils/asyncHandler";

export const app = express();

app.set("etag", "strong");
app.use(
  compression({
    filter: (req, res) => {
      if (req.path.startsWith("/api/events/stream")) return false;
      return compression.filter(req, res);
    },
  })
);
app.use((req, res, next) => {
  if (req.method === "GET" && req.path.startsWith("/api/")) {
    res.setHeader("Cache-Control", "private, no-cache");
  }
  next();
});
app.use(helmet());
app.use(
  cors({
    origin: env.CORS_ORIGIN.split(",").map((s) => s.trim()),
    credentials: true,
  })
);
app.use(express.json({ limit: "12mb" }));
app.use((req, res, next) => {
  if (!req.path.startsWith("/api/events/stream")) {
    req.setTimeout(30000);
    res.setTimeout(30000);
  }
  next();
});
app.use(morgan(env.NODE_ENV === "production" ? "combined" : "dev"));
app.use("/api", idempotencyMiddleware);

app.get(
  "/health",
  asyncHandler(async (_req, res) => {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ success: true, status: "ok", timestamp: new Date().toISOString() });
  })
);

app.use("/api/auth", authRouter);
app.use("/api/public/branding", publicBrandingRouter);
app.use("/api/public/offer", publicOfferRouter);
app.use("/api/organization", organizationRouter);
app.use("/api/employees", hrOfferRouter);
app.use("/api/employees", employeesRouter);
app.use("/api/onboarding", onboardingRouter);
app.use("/api/attendance", attendanceRouter);
app.use("/api/leaves", leavesRouter);
app.use("/api/recruitment", recruitmentRouter);
app.use("/api/payroll", payrollRouter);
app.use("/api/appraisals", appraisalsRouter);
app.use("/api/reports", reportsRouter);
app.use("/api/system", systemRouter);
app.use("/api/integrations/outlook", outlookRouter);
app.use("/api/events", eventsRouter);
app.use("/rest_api", biometricRouter);

app.use((_req, res) => {
  res.status(404).json({ success: false, message: "Route not found" });
});

app.use(errorHandler);

