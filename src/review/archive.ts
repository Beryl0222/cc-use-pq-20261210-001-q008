import { sha } from "../stream/sequence.js";
import type { FileResult } from "../stream/folds.js";
import { allowed, compare, hash, key, object } from "../corpus/fields.js";
import { policy, type Policy } from "../corpus/records.js";
import { balances } from "./balance.js";
import { citations, inspect, query, type EvidenceRow, type Inspection, type Query } from "./report.js";

export interface Body {
  schema: 1;
  issue: string;
  policy: Policy;
  query: Query;
  summary: Inspection["summary"];
  evidence: EvidenceRow[];
  folds: {
    file:string;
    start:number;
    end:number;
    hash:string;
    issue:string;
  }[];
}

export interface Archive {
  body: Body;
  checksum: string;
}

export function canonical(value: unknown): string {
  if (value===null || typeof value==="string" || typeof value==="boolean" ||
    (typeof value==="number" && Number.isFinite(value))) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "["+value.map(canonical).join(",")+"]";
  if (value && typeof value==="object") {
    const source=value as Record<string,unknown>;
    return "{"+Object.keys(source).sort(compare)
      .map(name=>JSON.stringify(name)+":"+canonical(source[name])).join(",")+"}";
  }
  throw new Error("archive has an unsupported value");
}

function sources(data: Inspection,evidence: EvidenceRow[]) {
  const byFile = new Map<string,Inspection["corpus"]["sources"]>();
  for (const row of data.corpus.sources) {
    if (row.state!=="chosen") continue;
    const rows = byFile.get(row.source) ?? [];
    rows.push(row);
    byFile.set(row.source,rows);
  }
  const seen = new Map<string,Body["folds"][number]>();
  for (const row of evidence) {
    const {file,issue,issuer,start,end} = row.location;
    const match = byFile.get(file)?.find(v=>v.issue===issue && v.issuer===issuer &&
      v.range.start<start && v.range.end>end);
    if (!match) throw new Error("citation is outside its accepted fold");
    const id = file+"/"+match.range.start;
    if (!seen.has(id)) seen.set(id,{file,issue,...match.range});
  }
  return [...seen.values()].sort((a,b)=>compare(a.file,b.file)||a.start-b.start);
}

export function issue(data: Inspection,name: unknown): Archive {
  const identifier = key(name,"issue");
  if (!data.summary.issuable) throw new Error("insufficient subject coverage");
  if (!balances(data.summary).balanced) throw new Error("field and institution ledgers disagree");
  const evidence = citations(data);
  const body: Body = {
    schema:1,
    issue:identifier,
    policy:data.settings,
    query:data.requested,
    summary:data.summary,
    evidence,
    folds:sources(data,evidence),
  };
  return {body,checksum:sha(canonical(body))};
}

export function readArchive(raw: unknown): Archive {
  const obj = object(raw,"archive");
  allowed(obj,["body","checksum"],"archive");
  const body = object(obj.body,"archive body");
  allowed(body,["schema","issue","policy","query","summary","evidence","folds"],"archive body");
  if (body.schema!==1 || !Array.isArray(body.evidence) || !Array.isArray(body.folds)) {
    throw new Error("invalid archive schema");
  }
  key(body.issue,"issue");
  policy(body.policy);
  query(body.query);
  const checksum = hash(obj.checksum);
  if (sha(canonical(body))!==checksum) throw new Error("archive checksum differs");
  return {body:body as unknown as Body,checksum};
}

function firstDifference(a: unknown,b: unknown,path: string): string|null {
  if (a===b) return null;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length!==b.length) return path+".length";
    for (let i=0;i<a.length;i++) {
      const found = firstDifference(a[i],b[i],path+"["+i+"]");
      if (found) return found;
    }
    return null;
  }
  if (a && b && typeof a==="object" && typeof b==="object" && !Array.isArray(a) && !Array.isArray(b)) {
    const previous=a as Record<string,unknown>;
    const newer=b as Record<string,unknown>;
    for (const name of [...new Set([...Object.keys(previous),...Object.keys(newer)])].sort(compare)) {
      const found = firstDifference(previous[name],newer[name],path+"."+name);
      if (found) return found;
    }
    return null;
  }
  return path;
}

export function verify(raw: unknown, files: FileResult[]) {
  const previous = readArchive(raw);
  const result = inspect(previous.body.policy,files,previous.body.query);
  if (!result.summary.issuable) return {
    issue:previous.body.issue,verified:false,expected:previous.checksum,actual:null,
    difference:"subject coverage", missing:result.summary.fields.filter(row=>!row.ready).map(v=>v.field),
  };
  const rebuilt = issue(result,previous.body.issue);
  const difference=firstDifference(previous.body,rebuilt.body,"body");
  return {issue:previous.body.issue,verified:difference===null && rebuilt.checksum===previous.checksum,
    expected:previous.checksum,actual:rebuilt.checksum,difference};
}

export function original(raw: unknown, files: FileResult[], handle: unknown) {
  const id = key(handle,"reference");
  const archive = readArchive(raw);
  return archive.body.evidence.filter(item=>item.id===id).map(item=>{
    const { location } = item;
    const file = files.find(v=>v.source===location.file);
    const folded = archive.body.folds.find(v=>v.file===location.file &&
      v.start<location.start && v.end>location.end && v.issue===location.issue);
    const source = file?.folds.find(v=>v.accepted && v.range.start===folded?.start &&
      v.range.end===folded?.end && v.range.hash===folded?.hash);
    if (!source) throw new Error("the cited fold is missing or has changed");
    const found = source.entries.find(e=>e.location.start===location.start &&
      e.location.end===location.end && e.location.hash===location.hash &&
      e.location.issuer===location.issuer);
    if (!found) throw new Error("the archived record has changed");
    return { type:item.type,id,location,record:found.row };
  });
}
