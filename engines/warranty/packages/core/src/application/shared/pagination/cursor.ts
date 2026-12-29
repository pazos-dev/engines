import { InstantRules } from "../../../domain/shared/rules/instant.js";
import { canonicalJson, sha256Hex } from "../idempotency/fingerprint.js";
import { PaginationError } from "./errors.js";
import type { CursorPage } from "./page.js";
import { PaginationRules } from "./rules.js";

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const BASE64_LOOKUP = new Map<string, number>(
  [...BASE64_ALPHABET].map((character, index) => [character, index]),
);
const CURSOR_VERSION = "v1";
const CURSOR_PREFIX = "warranty-cursor-v1";
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

export interface CursorPosition {
  readonly keys: readonly string[];
  readonly id: string;
}

export type CursorKeyKind = "none" | "instant";

/** Ventana keyset ya validada: pagina, cursor decodificado y claves de orden estables. */
export interface PageWindow {
  readonly collection: string;
  readonly fingerprint: string;
  readonly limit: number;
  readonly includeTotal: boolean;
  readonly after: CursorPosition | null;
  encode(keys: readonly string[], id: string): string;
}

export interface CursorEntry<T> {
  readonly item: T;
  readonly keys: readonly string[];
  readonly id: string;
}

export function cursorPageFromEntries<T>(
  window: PageWindow,
  entries: readonly CursorEntry<T>[],
  total?: number,
): CursorPage<T> {
  const hasMore = entries.length > window.limit;
  const visible = hasMore ? entries.slice(0, window.limit) : entries;
  const last = visible[visible.length - 1];
  const page: { items: readonly T[]; nextCursor?: string; total?: number } = {
    items: Object.freeze(visible.map((entry) => entry.item)),
  };
  if (hasMore && last !== undefined) {
    page.nextCursor = window.encode(last.keys, last.id);
  }
  if (window.includeTotal && total !== undefined) {
    page.total = total;
  }
  return Object.freeze(page);
}

interface CursorEnvelope {
  readonly v: 1;
  readonly c: string;
  readonly f: string;
  readonly k: readonly string[];
  readonly id: string;
}

/** Comparacion bytewise UTF-8 equivalente a `collate "C"` de PostgreSQL. */
export function compareUtf8(left: string, right: string): number {
  if (left === right) return 0;
  const leftBytes = utf8Bytes(left);
  const rightBytes = utf8Bytes(right);
  const length = Math.min(leftBytes.length, rightBytes.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (leftBytes[index] ?? 0) - (rightBytes[index] ?? 0);
    if (difference !== 0) return difference < 0 ? -1 : 1;
  }
  return leftBytes.length < rightBytes.length ? -1 : 1;
}

export function createPageWindow(args: {
  readonly page: unknown;
  readonly companyId: string;
  readonly collection: string;
  readonly filter: unknown;
  readonly keyKind: CursorKeyKind;
}): PageWindow {
  const page = parsePageObject(args.page);
  const limit = PaginationRules.limit(page.limit);
  const includeTotal = PaginationRules.total(page.total);
  const cursor = PaginationRules.cursor(page.cursor);
  const fingerprint = sha256Hex(
    canonicalJson({
      collection: args.collection,
      companyId: args.companyId,
      filter: args.filter,
    }),
  );
  const keyCount = args.keyKind === "none" ? 0 : 1;
  const after =
    cursor === null
      ? null
      : decodeCursor(cursor, args.collection, fingerprint, args.keyKind, keyCount);
  return {
    collection: args.collection,
    fingerprint,
    limit,
    includeTotal,
    after,
    encode(keys, id) {
      return encodeCursor(args.collection, fingerprint, args.keyKind, keys, id);
    },
  };
}

function parsePageObject(value: unknown): Record<string, unknown> {
  if (value === undefined) {
    return {};
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw PaginationError.invalidPage("page must be an object");
  }
  return value as Record<string, unknown>;
}

function encodeCursor(
  collection: string,
  fingerprint: string,
  keyKind: CursorKeyKind,
  keys: readonly string[],
  id: string,
): string {
  if (keyKind === "none" && keys.length !== 0) {
    throw new Error("invariant: cursor for this collection takes no sort keys");
  }
  if (keyKind === "instant" && keys.length !== 1) {
    throw new Error("invariant: instant cursor requires exactly one sort key");
  }
  if (typeof id !== "string" || id.length === 0) {
    throw new Error("invariant: cursor requires a non-empty id");
  }
  for (const key of keys) {
    if (typeof key !== "string") {
      throw new Error("invariant: cursor keys must be strings");
    }
    if (keyKind === "instant" && !isInstantKey(key)) {
      throw new Error("invariant: cursor instant key must be ISO UTC");
    }
  }
  const envelope: CursorEnvelope = {
    v: 1,
    c: collection,
    f: fingerprint,
    k: [...keys],
    id,
  };
  const payload = encodeBase64Url(utf8Bytes(JSON.stringify(envelope)));
  const checksum = sha256Hex(`${CURSOR_PREFIX}:${payload}`);
  return `${CURSOR_VERSION}.${payload}.${checksum}`;
}

function decodeCursor(
  cursor: string,
  collection: string,
  fingerprint: string,
  keyKind: CursorKeyKind,
  keyCount: number,
): CursorPosition {
  const parts = cursor.split(".");
  if (parts.length !== 3) {
    throw PaginationError.invalidCursor();
  }
  const [version, payload, checksum] = parts;
  if (version !== CURSOR_VERSION || payload === undefined || checksum === undefined) {
    throw PaginationError.invalidCursor();
  }
  if (payload.length === 0 || checksum.length !== 64) {
    throw PaginationError.invalidCursor();
  }
  const expected = sha256Hex(`${CURSOR_PREFIX}:${payload}`);
  if (checksum !== expected) {
    throw PaginationError.invalidCursor();
  }
  let envelope: unknown;
  try {
    const bytes = decodeBase64Url(payload);
    envelope = JSON.parse(bytesToUtf8(bytes));
  } catch {
    throw PaginationError.invalidCursor();
  }
  if (typeof envelope !== "object" || envelope === null || Array.isArray(envelope)) {
    throw PaginationError.invalidCursor();
  }
  const record = envelope as Record<string, unknown>;
  if (
    record.v !== 1 ||
    record.c !== collection ||
    record.f !== fingerprint ||
    typeof record.id !== "string" ||
    record.id.length === 0 ||
    !Array.isArray(record.k)
  ) {
    throw PaginationError.invalidCursor();
  }
  const keys: unknown[] = record.k;
  if (keys.length !== keyCount || !keys.every((key) => typeof key === "string")) {
    throw PaginationError.invalidCursor();
  }
  const stringKeys = keys as string[];
  if (keyKind === "instant") {
    const key = stringKeys[0];
    if (key === undefined || !isInstantKey(key)) {
      throw PaginationError.invalidCursor();
    }
  }
  return { keys: stringKeys, id: record.id };
}

function isInstantKey(value: string): boolean {
  if (!ISO_UTC.test(value)) return false;
  try {
    InstantRules.parseInstant(value, () => new Error("invalid instant"));
    return true;
  } catch {
    return false;
  }
}

function encodeBase64Url(bytes: Uint8Array): string {
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    const chunk = (first << 16) | ((second ?? 0) << 8) | (third ?? 0);
    output += BASE64_ALPHABET[(chunk >> 18) & 0x3f];
    output += BASE64_ALPHABET[(chunk >> 12) & 0x3f];
    if (second !== undefined) {
      output += BASE64_ALPHABET[(chunk >> 6) & 0x3f];
    }
    if (third !== undefined) {
      output += BASE64_ALPHABET[chunk & 0x3f];
    }
  }
  return output;
}

function decodeBase64Url(text: string): Uint8Array {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const character of text) {
    const value = BASE64_LOOKUP.get(character);
    if (value === undefined) {
      throw new Error("invalid base64url character");
    }
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  if (bits > 4) {
    throw new Error("invalid base64url length");
  }
  if (bits > 0 && (buffer & ((1 << bits) - 1)) !== 0) {
    throw new Error("non-zero base64url padding bits");
  }
  return Uint8Array.from(bytes);
}

function utf8Bytes(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    let codePoint = text.charCodeAt(index);
    if (codePoint >= 0xd800 && codePoint <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + (next - 0xdc00);
        index += 1;
      } else {
        codePoint = 0xfffd;
      }
    } else if (codePoint >= 0xdc00 && codePoint <= 0xdfff) {
      codePoint = 0xfffd;
    }
    if (codePoint < 0x80) {
      bytes.push(codePoint);
    } else if (codePoint < 0x800) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint < 0x10000) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

function bytesToUtf8(bytes: Uint8Array): string {
  let output = "";
  for (let index = 0; index < bytes.length;) {
    const first = bytes[index] ?? 0;
    let codePoint: number;
    if (first < 0x80) {
      codePoint = first;
      index += 1;
    } else if ((first & 0xe0) === 0xc0) {
      const second = bytes[index + 1] ?? 0;
      codePoint = ((first & 0x1f) << 6) | (second & 0x3f);
      index += 2;
    } else if ((first & 0xf0) === 0xe0) {
      const second = bytes[index + 1] ?? 0;
      const third = bytes[index + 2] ?? 0;
      codePoint = ((first & 0x0f) << 12) | ((second & 0x3f) << 6) | (third & 0x3f);
      index += 3;
    } else if ((first & 0xf8) === 0xf0) {
      const second = bytes[index + 1] ?? 0;
      const third = bytes[index + 2] ?? 0;
      const fourth = bytes[index + 3] ?? 0;
      codePoint =
        ((first & 0x07) << 18) | ((second & 0x3f) << 12) | ((third & 0x3f) << 6) | (fourth & 0x3f);
      index += 4;
    } else {
      throw new Error("invalid utf8 lead byte");
    }
    output += String.fromCodePoint(codePoint);
  }
  return output;
}
