import { app } from "./app";
import { env } from "./config/env";
import { prisma } from "./config/prisma";
import {
  processYearEndCarryForwardIfJanFirst,
  syncAllEmployeesLeaveBalances,
} from "./modules/leaves/leaves.rules";

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

async function runScheduledLeaveAccrual() {
  try {
    const carried = await processYearEndCarryForwardIfJanFirst();
    if (carried) {
      console.log("[LeaveAccrual] Processed Jan 1st automatic EL carry-forward and CL/SL reset.");
    }
    const count = await syncAllEmployeesLeaveBalances();
    console.log(`[LeaveAccrual] Synced CL/SL/EL balances for ${count} employees.`);
  } catch (err) {
    console.error("[LeaveAccrual] Failed to sync leave balances:", err);
  }
}

const server = app.listen(env.PORT, () => {
  console.log(`GA-HRMS API running on http://localhost:${env.PORT} (${env.NODE_ENV})`);
  void runScheduledLeaveAccrual();
});

const accrualTimer = setInterval(() => {
  void runScheduledLeaveAccrual();
}, ONE_DAY_MS);

async function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down gracefully...`);
  clearInterval(accrualTimer);
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

