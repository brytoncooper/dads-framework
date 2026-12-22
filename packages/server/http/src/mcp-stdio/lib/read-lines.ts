import type { Readable } from "node:stream";

/** One line of input, or notice that one was too long to hold. */
export type InputLine = Readonly<{ kind: "line"; text: string }> | Readonly<{ kind: "too-long" }>;

const NEWLINE = 0x0a;

/**
 * Splits a byte stream on `\n` and nothing else. `node:readline` also breaks
 * on U+2028 and U+2029, which JSON allows inside a string, so it would cut a
 * valid message in two. Bytes are decoded a whole line at a time, so a
 * character split across chunks survives. A line past `maxBytes` is reported
 * once and dropped as it arrives, never buffered. The last line needs no
 * newline.
 */
export async function* readLines(input: Readable, maxBytes: number): AsyncGenerator<InputLine, void, undefined> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError(`maxRequestBytes must be a positive safe integer, got ${String(maxBytes)}.`);
  }
  const line = new PendingLine(maxBytes);
  for await (const chunk of input) {
    let rest = bytesOf(chunk);
    for (let end = rest.indexOf(NEWLINE); end !== -1; end = rest.indexOf(NEWLINE)) {
      line.append(rest.subarray(0, end));
      yield line.take();
      rest = rest.subarray(end + 1);
    }
    line.append(rest);
  }
  if (!line.isEmpty) yield line.take();
}

/** The bytes of a line still arriving, up to the ceiling. */
class PendingLine {
  private parts: Buffer[] = [];
  private size = 0;

  constructor(private readonly maxBytes: number) {}

  get isEmpty(): boolean {
    return this.size === 0;
  }

  append(bytes: Buffer): void {
    this.size += bytes.length;
    if (this.size > this.maxBytes) this.parts = [];
    else this.parts.push(bytes);
  }

  take(): InputLine {
    const line: InputLine =
      this.size > this.maxBytes
        ? { kind: "too-long" }
        : { kind: "line", text: Buffer.concat(this.parts).toString("utf8") };
    this.parts = [];
    this.size = 0;
    return line;
  }
}

/** A stream with an encoding set, or a test's object stream, hands over strings. */
function bytesOf(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (typeof chunk === "string") return Buffer.from(chunk, "utf8");
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  throw new TypeError("MCP stdio input must be a stream of bytes or text");
}
