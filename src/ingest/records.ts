import { createHash } from "node:crypto";

const START = 30;
const END = 31;
const ESC = 27;
const mask = 32;
const limit = 16_384;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function sha256(raw: Uint8Array | string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export interface Position {
  channel: string;
  from: number;
  to: number;
}
export type Frame = { span: Position } &
  ({ value: unknown; bytes: number; digest: string } |
   { reason: "truncated" | "escape" | "oversize" | "payload" | "preamble" });

export class Records {
  private readonly storage = Buffer.alloc(limit);
  private offset = 0;
  private from?: number;
  private used = 0;
  private escaped = false;
  private fault?: "escape" | "oversize";
  private skipped?: number;
  private closed = false;

  constructor(private readonly channel: string, private readonly emit: (event: Frame) => void) {}

  push(bytes: Uint8Array) {
    if (this.closed) {
      throw new Error("cannot append after input ended");
    }
    for (const byte of bytes) {
      const position = this.offset++;
      if (this.from === undefined) {
        if (byte === START) {
          this.noise(position);
          this.begin(position);
        } else if (![10, 13, 9, 32].includes(byte)) {
          this.skipped ??= position;
        }
        continue;
      }
      if (this.escaped) {
        this.escaped = false;
        const value = byte ^ mask;
        if (value === START || value === END || value === ESC) {
          this.append(value);
          continue;
        }
        this.fault ??= "escape";
      } else if (byte === ESC) {
        this.escaped = true;
        continue;
      }
      if (byte === START) {
        this.emit({ span: this.span(position), reason: this.fault ?? "truncated" });
        this.begin(position);
      } else if (byte === END) {
        this.commit();
      } else {
        this.append(byte);
      }
    }
  }

  finish() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    if (this.from !== undefined) {
      this.emit({ span: this.span(this.offset), reason: this.fault ?? "truncated" });
    }
    this.noise(this.offset);
  }

  private begin(position: number) {
    this.from = position;
    this.used = 0;
    this.escaped = false;
    this.fault = undefined;
  }

  private append(byte: number) {
    if (this.fault) {
      return;
    }
    if (this.used === this.storage.length) {
      this.fault = "oversize";
      return;
    }
    this.storage[this.used++] = byte;
  }

  private span(to: number): Position {
    return { channel: this.channel, from: this.from!, to };
  }

  private noise(to: number) {
    if (this.skipped !== undefined) {
      this.emit({ span: { channel: this.channel, from: this.skipped, to }, reason: "preamble" });
      this.skipped = undefined;
    }
  }

  private commit() {
    const span = this.span(this.offset);
    const raw = this.storage.subarray(0, this.used);
    const fault = this.fault;
    this.from = undefined;
    if (fault) {
      this.emit({ span, reason: fault });
      return;
    }
    let value: unknown;
    try {
      value = JSON.parse(decoder.decode(raw));
    } catch {
      this.emit({ span, reason: "payload" });
      return;
    }
    this.emit({ span, value, bytes: raw.length, digest: sha256(raw) });
  }
}

export function framed(data: unknown) {
  const encoded = JSON.stringify(data);
  if (encoded === undefined || Buffer.byteLength(encoded) > limit) {
    throw new Error("record cannot be framed");
  }
  const payload: number[] = [START];
  for (const byte of Buffer.from(encoded)) {
    if ([START, END, ESC].includes(byte)) {
      payload.push(ESC, byte ^ mask);
    } else {
      payload.push(byte);
    }
  }
  payload.push(END);
  return Buffer.from(payload);
}
