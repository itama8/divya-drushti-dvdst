import type { StreamSpec } from "../analysis/rows.js";

/* The command registry: modules add commands with defineCommand; the dispatcher and the capability catalog read COMMANDS. */

interface OptionMetadata {
  description: string;
  choices?: readonly string[];
  valueType?: "integer";
  minimum?: number;
  maximum?: number;
  effectiveDefault?: string | number | boolean;
  defaultDescription?: string;
  minLength?: number;
  const?: string | number | boolean;
}
export type CatalogOption = OptionMetadata & { type: "string" | "boolean"; short?: string; default?: string | boolean };

/* Strips catalog metadata so the result can go to node:util parseArgs. */
export function parserOptions<const T extends Record<string, CatalogOption>>(options: T): { [K in keyof T]: Pick<T[K], Extract<keyof T[K], "type" | "short" | "default">> } {
  return Object.fromEntries(Object.entries(options).map(([name, option]) => [name, {
    type: option.type, ...(option.short === undefined ? {} : { short: option.short }),
    ...(option.default === undefined ? {} : { default: option.default }),
  }])) as { [K in keyof T]: Pick<T[K], Extract<keyof T[K], "type" | "short" | "default">> };
}

export type CommandGroup = "exploration" | "inspection" | "storage" | "live" | "staging" | "memory" | "utility";
export type CommandEffect = { kind: "cache-write" | "store-write" | "file-write" | "git-index-write" | "delete-store" | "execute-code"; when: string };
export type CommandDefinition = {
  /* Entry script, relative to src/cli. A module's script lives in its own folder: ../memory/cli.ts. */
  script: string;
  summary: string;
  group: CommandGroup;
  sessionSources: readonly string[];
  effects: readonly CommandEffect[];
  options: Record<string, CatalogOption>;
  positionals: { name: string; min: number; max?: number; description: string };
  constraints: readonly string[];
  limitations: readonly string[];
  examples: readonly string[][];
  output: { formats: readonly string[]; defaultFormat: string; shape: string; schema: StreamSpec | null };
  requiredOptions: readonly string[];
};

export const COMMANDS: Record<string, CommandDefinition> = {};

export function defineCommand(name: string, definition: CommandDefinition): void {
  if (Object.hasOwn(COMMANDS, name)) throw new Error(`Command ${JSON.stringify(name)} is defined twice`);
  COMMANDS[name] = definition;
}
