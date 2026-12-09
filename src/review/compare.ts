import { compare } from "../corpus/fields.js";
import { readArchive, type Body } from "./archive.js";

type Field = Body["summary"]["fields"][number];

function values(raw: Field|undefined) {
  return {
    works:raw?.works ?? 0,
    contribution:raw?.contribution ?? 0,
    incoming:raw?.incoming ?? 0,
    outgoing:raw?.outgoing ?? 0,
    offField:raw?.offField ?? 0,
  };
}

function joinFields(before: Field[], after: Field[]) {
  const left = new Map(before.map(v=>[v.field,v]));
  const right = new Map(after.map(v=>[v.field,v]));
  return [...new Set([...left.keys(),...right.keys()])].sort(compare).flatMap(field=>{
    const a = values(left.get(field));
    const b = values(right.get(field));
    const changed = (Object.keys(a) as (keyof typeof a)[]).filter(key=>a[key]!==b[key]);
    return changed.length ? [{field,changes:changed.map(metric=>({
      metric,before:a[metric],after:b[metric],delta:b[metric]-a[metric],
    }))}] : [];
  });
}

function evidence(before: Body,after: Body) {
  const key = (a: Body["evidence"][number])=>[a.type,a.id,a.location.hash].join("/");
  const old = new Map(before.evidence.map(row=>[key(row),row]));
  const newer = new Map(after.evidence.map(row=>[key(row),row]));
  return {
    gained:after.evidence.filter(row=>!old.has(key(row))).map(row=>({type:row.type,id:row.id,location:row.location})),
    lost:before.evidence.filter(row=>!newer.has(key(row))).map(row=>({type:row.type,id:row.id,location:row.location})),
  };
}

export function compareIssues(prior: unknown, latest: unknown) {
  const before=readArchive(prior).body;
  const after=readArchive(latest).body;
  if (before.policy.ledger!==after.policy.ledger ||
    before.query.first!==after.query.first || before.query.last!==after.query.last ||
    before.query.cutoff>=after.query.cutoff) {
    throw new Error("choose an earlier and a later issue of the same ledger and period");
  }
  return {
    ledger:before.policy.ledger,
    old:{issue:before.issue,cutoff:before.query.cutoff},
    current:{issue:after.issue,cutoff:after.query.cutoff},
    workDelta:after.summary.workCount-before.summary.workCount,
    linkDelta:after.summary.linkCount-before.summary.linkCount,
    fields:joinFields(before.summary.fields,after.summary.fields),
    evidence:evidence(before,after),
  };
}
