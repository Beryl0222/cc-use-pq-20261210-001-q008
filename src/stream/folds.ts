import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { allowed, count, hash, key, object } from "../corpus/fields.js";
import { MAX_FILE, record, Sequence, type Range, type Unit } from "./sequence.js";

export interface Header {
  issuer: string;
  issue: string;
  minute: number;
}
export interface Location extends Range {
  file: string;
  issuer: string;
  issue: string;
}
export interface Reading {
  location: Location;
  row: unknown;
}
export type Fault = { offset:number; detail:string };
export interface Fold {
  source: string;
  header: Header | null;
  range: Range;
  faults: Fault[];
  accepted: boolean;
  entries: Reading[];
}
export interface FileResult {
  source: string;
  sha256: string;
  length: number;
  faults: Fault[];
  folds: Fold[];
}
const MAX_BATCH = 20000;
const MAX_FOLDS = 2048;

function readHeader(data: unknown): Header {
  const row = object(data,"opening record");
  allowed(row,["kind","issuer","issue","minute","schema"],"opening record");
  if (row.kind !== "open" || row.schema !== 1) throw new Error("opening record requires schema 1");
  return { issuer:key(row.issuer,"issuer"), issue:key(row.issue,"issue"), minute:count(row.minute,"submitted time") };
}

class OpenFold {
  readonly faults: Fault[] = [];
  readonly entries: Reading[] = [];
  readonly body = createHash("sha256");
  readonly overall = createHash("sha256");
  readonly start: number;
  end: number;
  header: Header | null = null;

  constructor(readonly file: string, unit: Unit) {
    this.start = unit.range.start;
    this.end = unit.range.end;
    this.overall.update(Buffer.from(unit.range.hash,"hex"));
    try {
      if (!unit.valid) throw new Error(unit.error);
      this.header = readHeader(unit.data);
    } catch (err) {
      if (!(err instanceof Error)) throw err;
      this.fault(unit.range.start,err.message);
    }
  }

  fault(offset: number, detail: string) {
    if (this.faults.length < 24) this.faults.push({ offset,detail });
  }

  consume(unit: Unit) {
    this.end = unit.range.end;
    this.overall.update(Buffer.from(unit.range.hash,"hex"));
    if (!unit.valid) {
      this.fault(unit.range.start,unit.error);
      return;
    }
    if (!this.header) return;
    if (this.entries.length >= MAX_BATCH) {
      this.fault(unit.range.start,"too many entries in fold");
      return;
    }
    this.body.update(Buffer.from(unit.range.hash,"hex"));
    this.entries.push({
      location:{...unit.range,file:this.file,issuer:this.header.issuer,issue:this.header.issue},
      row:unit.data,
    });
  }

  finish(unit?: Extract<Unit,{valid:true}>): Fold {
    if (!unit) {
      this.fault(this.end,"fold missing closing record");
    } else {
      this.end = unit.range.end;
      this.overall.update(Buffer.from(unit.range.hash,"hex"));
      try {
        const row = object(unit.data,"closing record");
        allowed(row,["kind","entries","digest"],"closing record");
        if (count(row.entries,"record count",0,MAX_BATCH)!==this.entries.length) {
          this.fault(unit.range.start,"closing record count differs");
        }
        if (hash(row.digest)!==this.body.digest("hex")) {
          this.fault(unit.range.start,"closing record digest differs");
        }
      } catch (err) {
        if (!(err instanceof Error)) throw err;
        this.fault(unit.range.start,err.message);
      }
    }
    return {
      source:this.file, header:this.header, faults:this.faults,
      range:{start:this.start,end:this.end,hash:this.overall.digest("hex")},
      accepted:!!this.header && this.faults.length===0,
      entries:this.faults.length===0 ? this.entries : [],
    };
  }
}

class FileReader {
  readonly complaints: Fault[] = [];
  private readonly folds: Fold[] = [];
  private readonly bytes = createHash("sha256");
  private readonly decoder = new Sequence(unit=>this.receive(unit));
  private open: OpenFold | null = null;
  private length = 0;
  constructor(readonly source: string) {}

  private move(fold: Fold) {
    if (this.folds.length>=MAX_FOLDS) throw new Error("too many folds in file");
    this.folds.push(fold);
  }

  private receive(unit: Unit) {
    const value = unit.valid && unit.data && typeof unit.data==="object" ?
      unit.data as {kind?:unknown} : {};
    if (value.kind==="open") {
      if (this.open) this.move(this.open.finish());
      this.open = new OpenFold(this.source,unit);
    } else if (!this.open) {
      if (this.complaints.length<24) this.complaints.push({
        offset:unit.range.start,detail:unit.valid?"record without opening":unit.error,
      });
    } else if (unit.valid && value.kind==="close") {
      this.move(this.open.finish(unit));
      this.open = null;
    } else {
      this.open.consume(unit);
    }
  }

  push(part: Buffer) {
    this.decoder.push(part);
    this.length += part.length;
    this.bytes.update(part);
  }

  finish(): FileResult {
    this.decoder.finish();
    if (this.open) {
      this.move(this.open.finish());
      this.open = null;
    }
    return { source:this.source, sha256:this.bytes.digest("hex"),
      length:this.length, faults:this.complaints, folds:this.folds };
  }
}

export function parse(source: string, parts: Iterable<Buffer>) {
  const collector = new FileReader(source);
  for (const part of parts) collector.push(part);
  return collector.finish();
}

export async function read(source: string, filename: string, width: number) {
  const fd = await open(filename,constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const before = await fd.stat({bigint:true});
    if (!before.isFile() || before.size>BigInt(MAX_FILE)) throw new Error(source+" is not a bounded regular file");
    const collector = new FileReader(source);
    for await (const part of fd.createReadStream({autoClose:false,highWaterMark:width})) {
      collector.push(part as Buffer);
    }
    const result = collector.finish();
    const after = await fd.stat({bigint:true});
    if (BigInt(result.length)!==before.size || before.ctimeNs!==after.ctimeNs ||
      before.mtimeNs!==after.mtimeNs || before.size!==after.size) {
      throw new Error(source+" changed while being read");
    }
    return result;
  } finally {
    await fd.close();
  }
}

export function pack(header: Header, entries: unknown[]) {
  if (entries.length>MAX_BATCH) throw new Error("too many entries in fold");
  const first = record({kind:"open",schema:1,...header});
  const body = createHash("sha256");
  let length = first.length;
  const payload = entries.map(value=>{
    const chunk = record(value);
    length += chunk.length;
    if (length>MAX_FILE) throw new Error("fold exceeds file limit");
    body.update(createHash("sha256").update(chunk).digest());
    return chunk;
  });
  const last = record({kind:"close",entries:entries.length,digest:body.digest("hex")});
  if (length+last.length>MAX_FILE) throw new Error("fold exceeds file limit");
  return Buffer.concat([first,...payload,last]);
}
