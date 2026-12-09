import { compare, key } from "../corpus/fields.js";
import type { Decision } from "../corpus/replay.js";
import type { Inspection } from "./report.js";

interface RevisionStatus {
  reference: string;
  version: number;
  accepted: number;
  rejected: number;
  sources: string[];
  latestMinute: number;
}

const resolved = new Set(["applied", "revised", "retired"]);

function byVersion(entries: Decision[]) {
  const slots = new Map<string, RevisionStatus>();
  for (const item of entries) {
    if (item.reference===null || item.version===null) continue;
    const index = item.reference+"/"+item.version;
    const slot = slots.get(index) ?? {
      reference:item.reference,version:item.version,accepted:0,rejected:0,
      sources:[],latestMinute:item.minute,
    };
    if (resolved.has(item.state)) slot.accepted++;
    else if (item.state!=="duplicate") slot.rejected++;
    const name = item.location.issuer+"/"+item.location.issue;
    if (!slot.sources.includes(name)) slot.sources.push(name);
    slot.latestMinute = Math.max(slot.latestMinute,item.minute);
    slots.set(index,slot);
  }
  return [...slots.values()].sort((a,b)=>compare(a.reference,b.reference)||a.version-b.version)
    .map(row=>({...row,sources:row.sources.sort(compare)}));
}

export function revisionRegister(data: Inspection, issuer: unknown) {
  const name = issuer===null ? null : key(issuer,"issuer");
  if (name && !data.settings.institutions.some(item=>item.id===name)) {
    throw new Error("unknown issuer "+name);
  }
  const visible = data.corpus.outcomes.filter(row=>name===null || row.location.issuer===name);
  return {
    issuer:name,
    cutoff:data.requested.cutoff,
    versions:byVersion(visible),
    malformed:visible.filter(row=>row.reference===null),
  };
}
