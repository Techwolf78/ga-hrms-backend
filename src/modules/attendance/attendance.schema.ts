import { z } from "zod";

export const createShiftSchema = z.object({
  name: z.string().min(1),
  code: z.string().min(1),
  startTime: z.string().min(4),
  endTime: z.string().min(4),
  graceMinutes: z.number().int().min(0).default(15),
  halfDayThresholdHours: z.number().min(1).max(12).default(4.5),
  workDays: z.array(z.string()).default(["MON", "TUE", "WED", "THU", "FRI"]),
});

export const updateShiftSchema = createShiftSchema.partial();

export const punchSchema = z.object({
  employeeId: z.string().min(1).optional(),
  type: z.enum(["IN", "OUT"]),
  source: z.enum(["WEB", "BIOMETRIC_DEVICE", "MOBILE_GPS"]).default("WEB"),
  location: z.string().optional(),
  date: z.string().optional(),
  time: z.string().optional(),
});

export const biometricSyncSchema = z.object({
  punches: z.array(
    z.object({
      employeeCode: z.string().min(1),
      date: z.string().min(8),
      time: z.string().min(4),
      type: z.enum(["IN", "OUT"]),
    })
  ),
});

export const importLogsSchema = z.object({
  logs: z
    .array(
      z.object({
        employeeCode: z.string().min(1),
        date: z.string().min(8), // YYYY-MM-DD
        time: z.string().min(4), // HH:mm
        attState: z.string().optional(),
        deviceName: z.string().optional(),
      })
    )
    .min(1),
});
      location: z.string().optional(),
    })
  ),
});

export const createRegularizationSchema = z.object({
  employeeId: z.string().min(1).optional(),
  date: z.string().min(8),
  missingPunchType: z.enum(["IN", "OUT", "BOTH"]),
  requestedTime: z.string().min(1),
  reason: z.string().min(3),
});

export const reviewRegularizationSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  comments: z.string().optional(),
});

