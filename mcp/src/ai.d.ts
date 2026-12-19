// Types for ai.js, so the cockpit's tests can check both AI layers give the same answers.
import type { ChildProcess, ExecFileOptions, SpawnOptions } from "node:child_process";

export type ClaudeMode = "subscription" | "api-key" | "off";
export type OpenAIMode = "chatgpt-login" | "api-key" | "off";
export interface AiModes { claude: ClaudeMode; openai: OpenAIMode }
export interface AiConfig extends AiModes {
  readonly anthropicApiKey: string | null;
  readonly openaiApiKey: string | null;
}
export const CLAUDE_MODES: readonly ClaudeMode[];
export const OPENAI_MODES: readonly OpenAIMode[];
export const AI_DEFAULTS: Readonly<AiModes>;
export const AI_ENV: Readonly<{ claude: string; anthropicApiKey: string; openai: string; openaiApiKey: string }>;
export const AI_KEY_ENV: readonly string[];
export function shownMode(v: string): string;
export function makeAiConfig(modes: AiModes, keys?: { anthropicApiKey?: string | null; openaiApiKey?: string | null }): AiConfig;
export function readAiConfig(o?: { env?: Record<string, string | undefined>; file?: string; warn?: (m: string) => void }): AiConfig;
export function aiConfig(): AiConfig;
export function setAiConfig(cfg: AiConfig | null): void;
export function aiModes(cfg?: AiConfig): AiModes;
export class AiProviderOffError extends Error {
  readonly status: 503;
  readonly code: "ai-off";
}
export function claudeUnavailable(what?: string, cfg?: AiConfig): AiProviderOffError | null;
export function redactSecrets(s: string, cfg?: AiConfig): string;
export function CLAUDE_INSTALL_PLACES(): string[];
export function findClaudeBin(o?: { env?: Record<string, string | undefined>; searchPath?: string }): string;
export function claudeChildEnv(base?: Record<string, string | undefined>, cfg?: AiConfig): Record<string, string | undefined>;
export function failedChild(error: Error): ChildProcess;
export function spawnClaude(args: string[], o?: Omit<SpawnOptions, "env"> & { bin?: string; env?: Record<string, string | undefined>; what?: string }): ChildProcess;
export function execFileClaude(args: string[], o?: ExecFileOptions & { bin?: string; what?: string }, callback?: (err: Error | null, stdout: string, stderr: string) => void): ChildProcess;
