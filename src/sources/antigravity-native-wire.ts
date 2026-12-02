import { isObject } from "../pi/read-jsonl.js";

type WireValue = bigint | Uint8Array;
type WireFields = Map<number, WireValue[]>;

// The subset below comes from the protobuf descriptors shipped in Antigravity
// CLI 1.5.21 (cortex_pb, codeium_common_pb, and jetski_cortex_pb).
function readWire(bytes: Uint8Array): WireFields {
  const fields: WireFields = new Map();
  let cursor = 0;
  function varint(): bigint {
    let value = 0n;
    for (let index = 0; index < 10; index++) {
      const byte = bytes[cursor++];
      if (byte === undefined || (index === 9 && byte > 1)) throw new Error("Invalid protobuf varint");
      value |= BigInt(byte & 0x7f) << BigInt(7 * index);
      if (byte < 0x80) return value;
    }
    throw new Error("Invalid protobuf varint");
  }

  while (cursor < bytes.length) {
    const tag = varint();
    const field = Number(tag >> 3n);
    const format = Number(tag & 7n);
    if (field < 1 || field > 0x1fffffff) throw new Error("Invalid protobuf field number");
    if (format === 1 || format === 5) {
      cursor += format === 1 ? 8 : 4;
      if (cursor > bytes.length) throw new Error("Truncated protobuf field");
      continue;
    }
    let value: WireValue;
    if (format === 0) {
      value = varint();
    } else if (format === 2) {
      const length = varint();
      if (length > bytes.length - cursor) throw new Error("Truncated protobuf field");
      const end = cursor + Number(length);
      value = bytes.subarray(cursor, end);
      cursor = end;
    } else {
      throw new Error("Unsupported protobuf wire type");
    }
    const previous = fields.get(field);
    if (previous === undefined) fields.set(field, [value]);
    else previous.push(value);
  }
  return fields;
}

const utf8 = new TextDecoder("utf-8", { fatal: true });
const bytesAt = (fields: WireFields, field: number) => fields.get(field)?.at(-1);
const messageAt = (fields: WireFields, field: number) => {
  const value = bytesAt(fields, field);
  return value instanceof Uint8Array ? readWire(value) : new Map<number, WireValue[]>();
};
const stringAt = (fields: WireFields, field: number) => {
  const value = bytesAt(fields, field);
  return value instanceof Uint8Array ? utf8.decode(value) : undefined;
};
const integerAt = (fields: WireFields, field: number) => {
  const value = bytesAt(fields, field);
  return typeof value === "bigint" && value <= Number.MAX_SAFE_INTEGER ? Number(value) : undefined;
};

function timestampAt(fields: WireFields, field: number): string | undefined {
  const time = messageAt(fields, field);
  const seconds = integerAt(time, 1);
  const nanos = integerAt(time, 2) ?? 0;
  if (seconds === undefined || nanos >= 1e9 || seconds * 1000 > 8.64e15) return undefined;
  return new Date(seconds * 1000 + Math.floor(nanos / 1e6)).toISOString();
}

export function nativeSummaryCreatedAt(raw: unknown, id: string): string | undefined {
  if (!(raw instanceof Uint8Array)) return undefined;
  try {
    const summary = readWire(raw);
    if (stringAt(summary, 4) === id) return timestampAt(summary, 7);
  } catch {
    // The index columns remain usable even if the optional proto is unknown.
  }
}

export function nativeTrajectoryMetadata(raw: unknown) {
  if (!(raw instanceof Uint8Array)) return {};
  const fields = readWire(raw);
  return {
    timestamp: timestampAt(fields, 2),
    workspaceUris: (fields.get(7) ?? []).flatMap(value => value instanceof Uint8Array ? [utf8.decode(value)] : []),
  };
}

export interface NativeToolCall {
  id: string;
  name: string;
  arguments?: Record<string, unknown>;
}

function toolCall(fields: WireFields): NativeToolCall | undefined {
  const id = stringAt(fields, 1);
  const name = stringAt(fields, 2);
  if (!id || !name) return undefined;
  const raw = stringAt(fields, 3);
  let args: unknown;
  if (raw !== undefined) {
    try {
      args = JSON.parse(raw);
    } catch {
      // Keep the call identity when arguments were malformed or absent.
    }
  }
  return { id, name, ...(isObject(args) ? { arguments: args } : {}) };
}

export type NativeStep = {
  createdAt?: string | undefined;
  completedAt?: string | undefined;
} & (
  | { kind: "user"; text: string; submitted: boolean }
  | { kind: "assistant"; text?: string | undefined; thinking?: string | undefined; calls: NativeToolCall[] }
  | { kind: "tool"; call: NativeToolCall; text?: string | undefined; resultState?: "done" | "error" | undefined }
  | { kind: "system"; text?: string | undefined; eventType?: string | undefined }
  | { kind: "unsupported"; reason: string }
);

export function decodeNativeStep(stepType: number, status: number, format: number, raw: unknown): NativeStep {
  if (format !== 0) return { kind: "unsupported", reason: "unknown-step-format" };
  if (!(raw instanceof Uint8Array) || raw.length === 0) return { kind: "unsupported", reason: "missing-step-payload" };
  try {
    const step = readWire(raw);
    if (integerAt(step, 1) !== stepType || (integerAt(step, 4) ?? 0) !== status) {
      return { kind: "unsupported", reason: "step-envelope-mismatch" };
    }
    const meta = messageAt(step, 5);
    const time = { createdAt: timestampAt(meta, 1), completedAt: timestampAt(meta, 8) };
    switch (stepType) {
      case 14: {
        const input = messageAt(step, 19);
        const text = stringAt(input, 2) ?? stringAt(input, 1);
        if (text) return { ...time, kind: "user", text, submitted: integerAt(meta, 3) === 4 };
        break;
      }
      case 15: {
        const response = messageAt(step, 20);
        const text = stringAt(response, 1);
        const thinking = integerAt(response, 5) === 1 ? undefined : stringAt(response, 3);
        const calls = (response.get(7) ?? []).flatMap(value => {
          const call = value instanceof Uint8Array ? toolCall(readWire(value)) : undefined;
          return call ? [call] : [];
        });
        if (text || thinking || calls.length) return { ...time, kind: "assistant", text, thinking, calls };
        break;
      }
      case 101: {
        const system = messageAt(step, 114);
        return { ...time, kind: "system", text: stringAt(system, 1), eventType: stringAt(system, 3) };
      }
      case 132: {
        const call = toolCall(messageAt(meta, 4));
        if (!call) break;
        const result = messageAt(messageAt(step, 140), 2);
        const resultStep = messageAt(result, 9);
        const error = stringAt(resultStep, 20);
        const matchingError = stringAt(resultStep, 1) === call.id ? error : undefined;
        const details = messageAt(step, 31);
        const errorText = status === 7 ? (stringAt(details, 1) || stringAt(details, 2)) : undefined;
        const text = matchingError || (stringAt(result, 1) ?? errorText);
        // DONE confirms the result was saved. Tool success still depends on
        // positive evidence from the tool itself.
        const resultState = status === 7 || (status === 3 && matchingError) ? "error" : status === 3 ? "done" : undefined;
        return { ...time, kind: "tool", call, text, resultState };
      }
    }
    return { ...time, kind: "unsupported", reason: "unmapped-step-payload" };
  } catch {
    return { kind: "unsupported", reason: "malformed-step-payload" };
  }
}
