import { createHash } from "node:crypto";

export const RS = 0x1e;
export const LF = 0x0a;
export const MAX_RECORD = 32768;
export const MAX_FILE = 32 * 1024 * 1024;
const decoder = new TextDecoder("utf8", { fatal:true, ignoreBOM:true });

export function sha(data: Uint8Array | string) {
  return createHash("sha256").update(data).digest("hex");
}

export interface Range {
  start: number;
  end: number;
  hash: string;
}
export type Unit = { range: Range } & (
  { valid:true; data:unknown } | { valid:false; error:string }
);
type State = "between" | "inside" | "dropping";

export class Sequence {
  private position = 0;
  private start = 0;
  private used = 0;
  private readonly body = Buffer.allocUnsafe(MAX_RECORD);
  private readonly delimiter = Buffer.from([RS, LF]);
  private state: State = "between";
  private frame = createHash("sha256");
  private done = false;

  constructor(private readonly onUnit: (record: Unit) => void) {}

  private begin(at: number) {
    this.state = "inside";
    this.start = at;
    this.used = 0;
    this.frame = createHash("sha256");
    this.frame.update(this.delimiter.subarray(0,1));
  }

  private emit(end: number, reason?: string) {
    const range: Range = { start:this.start, end, hash:this.frame.digest("hex") };
    if (reason) {
      this.onUnit({ valid:false, range, error:reason });
      return;
    }
    let data: unknown;
    try {
      data = JSON.parse(decoder.decode(this.body.subarray(0,this.used)));
    } catch {
      this.onUnit({ valid:false, range, error:"invalid UTF-8 JSON record" });
      return;
    }
    this.onUnit({ valid:true, range, data });
  }

  push(bytes: Buffer) {
    if (this.done) throw new Error("sequence already finished");
    if (this.position + bytes.length > MAX_FILE) throw new Error("sequence exceeds file limit");
    let offset = 0;
    while (offset < bytes.length) {
      if (this.state === "between" || this.state === "dropping") {
        const next = bytes.indexOf(RS,offset);
        const edge = next < 0 ? bytes.length : next;
        if (edge > offset && this.state === "between") {
          this.start = this.position + offset;
          this.frame = createHash("sha256");
          this.frame.update(bytes.subarray(offset,offset+1));
          this.emit(this.start+1,"unexpected byte outside a record");
          this.state = "dropping";
        }
        if (next < 0) break;
        this.begin(this.position+next);
        offset = next+1;
        continue;
      }
      const rs = bytes.indexOf(RS,offset);
      const lf = bytes.indexOf(LF,offset);
      const edge = Math.min(rs<0 ? bytes.length:rs,lf<0 ? bytes.length:lf);
      const count = edge-offset;
      const canTake = Math.min(count,MAX_RECORD-this.used);
      this.frame.update(bytes.subarray(offset,offset+canTake));
      bytes.copy(this.body,this.used,offset,offset+canTake);
      this.used += canTake;
      if (canTake < count) {
        this.frame.update(bytes.subarray(offset+canTake,offset+canTake+1));
        this.emit(this.position+offset+canTake+1,"record exceeds byte limit");
        this.state = "dropping";
        offset = edge;
      } else if (edge < bytes.length && bytes[edge] === RS) {
        this.emit(this.position+edge,"record was interrupted before LF");
        this.begin(this.position+edge);
        offset = edge+1;
      } else if (edge < bytes.length) {
        this.frame.update(this.delimiter.subarray(1));
        this.emit(this.position+edge+1);
        this.state = "between";
        offset = edge+1;
      } else {
        offset = edge;
      }
    }
    this.position += bytes.length;
  }

  finish() {
    if (this.done) return;
    this.done = true;
    if (this.state === "inside") this.emit(this.position,"record cut at end of file");
  }
}

export function record(value: unknown) {
  const text = JSON.stringify(value);
  if (text === undefined) throw new Error("missing sequence record");
  const data = Buffer.from(text);
  if (data.length > MAX_RECORD) throw new Error("record exceeds byte limit");
  return Buffer.concat([Buffer.from([RS]),data,Buffer.from([LF])]);
}
