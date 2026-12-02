import { isAbsolute, resolve } from "node:path";

const prefix = "antigravity-native:";
export const ANTIGRAVITY_SESSION_ID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/** Identifies a saved session within one profile, including when profiles share an ID. */
export function antigravityLocator(dataRoot: string, id: string): string {
  return `${prefix}${encodeURIComponent(dataRoot)}#${id}`;
}

export function parseAntigravityLocator(value: string): { dataRoot: string; id: string } | undefined {
  if (!value.startsWith(prefix)) return undefined;
  const separator = value.indexOf("#", prefix.length);
  if (separator < 0) return undefined;
  const id = value.slice(separator + 1);
  if (!ANTIGRAVITY_SESSION_ID.test(id)) return undefined;
  try {
    const dataRoot = decodeURIComponent(value.slice(prefix.length, separator));
    if (isAbsolute(dataRoot) && !dataRoot.includes("\0") && antigravityLocator(dataRoot, id) === value) return { dataRoot, id };
  } catch {
    // Malformed percent encoding is not a locator.
  }
}

export function segmentLocation(value: string): string {
  return parseAntigravityLocator(value) === undefined ? resolve(value) : value;
}

export function isSegmentLocation(value: string): boolean {
  return isAbsolute(value) || parseAntigravityLocator(value) !== undefined;
}
