import { compare } from "../corpus/fields.js";
import { UNIT } from "./ledger.js";
import type { Inspection } from "./report.js";

interface Balance {
  subject: string;
  workUnits: number;
  expectedWorkUnits: number;
  sentUnits: number;
  expectedSentUnits: number;
  receivedUnits: number;
  expectedReceivedUnits: number;
  status: boolean;
}

type Summary=Inspection["summary"];

function ledgerCheck(field: Summary["fields"][number]): Balance {
  const workUnits = field.institutions.reduce((total,row)=>total+row.contributions,0);
  const sentUnits = field.institutions.reduce((total,row)=>total+row.outward,0);
  const receivedUnits = field.institutions.reduce((total,row)=>total+row.received,0);
  const expectedWorkUnits = field.works*UNIT;
  const expectedSentUnits = field.outgoing*UNIT;
  const expectedReceivedUnits = field.incoming*UNIT;
  return {
    subject:field.field,
    workUnits,
    expectedWorkUnits,
    sentUnits,
    expectedSentUnits,
    receivedUnits,
    expectedReceivedUnits,
    status:workUnits===expectedWorkUnits && field.contribution===expectedWorkUnits &&
      sentUnits===expectedSentUnits && receivedUnits===expectedReceivedUnits,
  };
}

function groupChannels(entries: Summary["matrix"], role: "from"|"to") {
  const counted = new Map<string,number>();
  for (const entry of entries) {
    counted.set(entry[role],(counted.get(entry[role]) ?? 0)+entry.total);
  }
  return counted;
}

interface Discrepancy {
  field: string;
  metric: "outgoing" | "incoming" | "offField";
  matrix: number;
  fieldCount: number;
}

export function balances(summary: Summary) {
  const outgoing = groupChannels(summary.matrix,"from");
  const incoming = groupChannels(summary.matrix,"to");
  const offField = groupChannels(summary.matrix.filter(row=>row.from!==row.to),"from");
  const unknown = new Set([...outgoing.keys(),...incoming.keys()]);
  const disagreements: Discrepancy[] = [];
  for (const row of summary.fields) {
    unknown.delete(row.field);
    for (const [metric,tally] of [["outgoing",outgoing],["incoming",incoming],["offField",offField]] as const) {
      const expected=tally.get(row.field) ?? 0;
      if (expected!==row[metric]) disagreements.push({
        field:row.field,metric,matrix:expected,fieldCount:row[metric],
      });
    }
  }
  const results = summary.fields.map(ledgerCheck);
  const fieldWorks = summary.fields.reduce((a,row)=>a+row.works,0);
  const channels = summary.matrix.reduce((a,row)=>a+row.total,0);
  const hold = [...unknown].sort(compare);
  return {
    balanced: results.every(row=>row.status) && disagreements.length===0 && hold.length===0 &&
      fieldWorks===summary.workCount && channels===summary.linkCount,
    fields:results,matrixDiscrepancies:disagreements,unknownFields:hold,
    works:{summary:summary.workCount,fields:fieldWorks},
    links:{summary:summary.linkCount,matrix:channels},
  };
}

export function cutEdges(data: Inspection, centre: string) {
  const impacted = data.network.links.flatMap(edge=>{
    if (edge.from.id!==centre && edge.to.id!==centre) return [];
    return [{
      id:edge.id,
      from:edge.from.id,
      to:edge.to.id,
      fields:[edge.from.field,edge.to.field],
      proof:edge.proof.location,
    }];
  });
  const excluded = data.network.excluded.filter(row=>row.from===centre||row.to===centre).map(row=>({
    id:row.id,
    reason:row.reason,
    from:row.from,
    to:row.to,
    location:row.proof.location,
  }));
  return { root:centre,connected:impacted,omitted:excluded };
}
