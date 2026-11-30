type Stream = "stdout" | "stderr";

const hidden = Buffer.from("[hidden secret]");

/** One filter per child. The journal receives only bytes the filter has released. */
export class ExtensionJournalFilter {
  private readonly values: Buffer[] = [];
  private readonly tails = new Map<Stream, Buffer>();
  private longest = 1;

  constructor(private readonly emit: (stream: Stream, data: Buffer) => void) {}

  remember(bytes: Uint8Array) {
    this.add(Buffer.from(bytes));
    try {
      const fields: unknown = JSON.parse(new TextDecoder().decode(bytes));
      if (fields && typeof fields === "object" && !Array.isArray(fields)) {
        for (const value of Object.values(fields)) if (typeof value === "string") this.add(Buffer.from(value));
      }
    } catch {
      // Some raw protocol peers request an opaque secret rather than a JSON map.
    }
  }

  private add(value: Buffer) {
    if (value.length < 4 || this.values.some((known) => known.equals(value))) {
      value.fill(0);
      return;
    }
    this.values.push(value);
    this.values.sort((a, b) => b.length - a.length);
    this.longest = Math.max(this.longest, value.length);
  }

  write(stream: Stream, chunk: Buffer, final = false) {
    const tail = this.tails.get(stream);
    const input = tail ? Buffer.concat([tail, chunk]) : chunk;
    tail?.fill(0);
    const limit = final ? input.length : Math.max(0, input.length - this.longest + 1);
    let at = 0;
    while (at < limit) {
      let start = limit;
      let match: Buffer | undefined;
      for (const value of this.values) {
        const found = input.indexOf(value, at);
        if (found >= at && found < start) {
          start = found;
          match = value;
        }
      }
      if (at < start) this.emit(stream, input.subarray(at, start));
      if (match) this.emit(stream, hidden);
      at = start + (match?.length ?? 0);
    }
    this.tails.delete(stream);
    if (at < input.length) this.tails.set(stream, Buffer.from(input.subarray(at)));
    if (tail) input.fill(0);
  }

  close() {
    for (const stream of this.tails.keys()) this.write(stream, Buffer.alloc(0), true);
    for (const value of this.values) value.fill(0);
    this.values.length = 0;
  }
}
