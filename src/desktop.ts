import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Backup, Mutation, Snapshot, Task } from "./tasks";

export const desktop = {
  available: isTauri,
  tasks: () => invoke<Task[]>("list_tasks"),
  mutate: (operationId: string, day: string, operation: Mutation) =>
    invoke<Task[]>("mutate_tasks", { operationId, day, operation }),
  pin: () => invoke<boolean>("read_pin"),
  setPin: (pinned: boolean) => invoke<boolean>("set_pin", { pinned }),
  exportBackup: () => invoke<boolean>("export_backup"),
  pickBackup: () => invoke<Backup | null>("pick_backup"),
  snapshots: () => invoke<Snapshot[]>("list_snapshots"),
  snapshot: (id: number) => invoke<Backup>("read_snapshot", { id }),
};
