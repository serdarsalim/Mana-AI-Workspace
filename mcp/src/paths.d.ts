// Types for paths.js, so the cockpit's tests can check both paths modules give the same answers.
export type AppDataKey =
  | "floorPlan" | "canvas" | "officeSettings" | "officeStaff" | "officeShifts" | "officePaused"
  | "inboxState" | "inboxLog" | "inboxPaused" | "proposals";
export interface ManaPaths {
  code: string;
  dashboard: string;
  tools: string;
  data: string | null;
  vault: string;
  db: string;
  uploads: string;
  privateBooks: string;
  openaiAuth: string;
  proposals: string;
}
export const APP_DATA: Readonly<Record<AppDataKey, string>>;
export const LEGACY_APP_DATA: Readonly<Record<AppDataKey, string>>;
export function codeRootFrom(from: string): string;
export function manaPaths(env?: Record<string, string | undefined>, from?: string): ManaPaths;
export function currentAppDataPath(vault: string, key: AppDataKey): string;
