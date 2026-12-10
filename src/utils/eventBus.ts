import { EventEmitter } from "events";

export type DataChangeType = "ATTENDANCE_UPDATED" | "LEAVES_UPDATED";

export interface DataChangeEvent {
  type: DataChangeType;
  employeeId?: string;
  date?: string;
  timestamp: string;
}

class HrmsEventBus extends EventEmitter {}

export const eventBus = new HrmsEventBus();
eventBus.setMaxListeners(200);

export function emitDataChange(type: DataChangeType, meta?: { employeeId?: string; date?: string }): void {
  const payload: DataChangeEvent = {
    type,
    employeeId: meta?.employeeId,
    date: meta?.date,
    timestamp: new Date().toISOString(),
  };
  eventBus.emit("change", payload);
}

