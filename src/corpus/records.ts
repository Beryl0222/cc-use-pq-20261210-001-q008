import type { Reading } from "../stream/folds.js";
import { allowed, array, compare, count, key, label, object, unique } from "./fields.js";

export interface Institution {
  id: string;
  name: string;
  fields: string[];
}

export interface Policy {
  ledger: string;
  institutions: Institution[];
  subjects: {id:string;name:string;minimum:number}[];
}

export function policy(raw: unknown): Policy {
  const row = object(raw,"policy");
  allowed(row,["ledger","institutions","subjects"],"policy");
  const subjects = array(row.subjects,"subjects",1,50,item=>{
    const rule = object(item,"subject");
    allowed(rule,["id","name","minimum"],"subject");
    return { id:key(rule.id,"subject"),name:label(rule.name,"subject name"),minimum:count(rule.minimum,"minimum coverage",1,1000) };
  });
  unique(subjects.map(row=>row.id),"subject");
  const recognized = new Set(subjects.map(row=>row.id));
  const institutions = array(row.institutions,"institutions",1,100,item=>{
    const cell = object(item,"institution");
    allowed(cell,["id","name","fields"],"institution");
    const fields = array(cell.fields,"fields",0,50,value=>key(value,"field"));
    if (fields.some(field=>!recognized.has(field))) throw new Error("institution has unrecognized field");
    unique(fields,"institution field");
    return { id:key(cell.id,"institution"),name:label(cell.name,"institution name"),fields:fields.sort(compare) };
  });
  unique(institutions.map(row=>row.id),"institution");
  return { ledger:key(row.ledger,"ledger"),institutions:institutions.sort((a,b)=>compare(a.id,b.id)),
    subjects:subjects.sort((a,b)=>compare(a.id,b.id)) };
}

export interface Work {
  kind: "work";
  id: string;
  version: number;
  title: string;
  field: string;
  year: number;
  affiliations: string[];
}

export interface Citation {
  kind: "cite";
  id: string;
  version: number;
  from: string;
  to: string;
  evidence: string;
}

export interface Retire {
  kind: "retire";
  target: "work" | "cite";
  id: string;
  version: number;
  note: string;
}

export type Scope = "works" | "works_citations";

export interface Handover {
  kind: "handover";
  id: string;
  from: string;
  to: string;
  scope: Scope;
  works: {id:string;version:number}[];
  effective: number;
  version: number;
  withdrawn: boolean;
}

export type Entry = Work | Citation | Retire;
export type Current<T> = T & { location: Reading["location"]; minute:number };
export type Type = "work" | "cite";

function affiliations(rows: unknown) {
  const entries = array(rows,"affiliations",1,30,item=>key(item,"affiliation"));
  return [...new Set(entries)].sort(compare);
}

export function decode(raw: unknown): Entry | Handover {
  const row = object(raw,"entry");
  const id = key(row.id,"entry id");
  const version = count(row.version,"entry version",1,99999);
  if (row.kind==="work") {
    allowed(row,["kind","id","version","title","field","year","affiliations"],"work");
    return { kind:row.kind,id,version,title:label(row.title,"work title"),field:key(row.field,"field"),
      year:count(row.year,"publication year",1900,2300),affiliations:affiliations(row.affiliations) };
  }
  if (row.kind==="cite") {
    allowed(row,["kind","id","version","from","to","evidence"],"citation");
    const from = key(row.from,"citing work");
    const to = key(row.to,"cited work");
    if (from===to) throw new Error("a work may not cite itself");
    return { kind:row.kind,id,version,from,to,evidence:label(row.evidence,"citation evidence") };
  }
  if (row.kind==="retire") {
    allowed(row,["kind","target","id","version","note"],"retirement");
    if (row.target!=="work" && row.target!=="cite") throw new Error("retirement requires a recognised target");
    return { kind:row.kind,id,version,target:row.target,note:label(row.note,"retirement note") };
  }
  if (row.kind==="handover") {
    allowed(row,["kind","id","from","to","scope","works","effective","version","withdrawn"],"handover");
    const from = key(row.from,"handover source");
    const to = key(row.to,"handover successor");
    if (row.scope!=="works" && row.scope!=="works_citations") throw new Error("handover scope is not recognized");
    const works = array(row.works,"handover works",1,200,item=>{
      const cell = object(item,"handover work");
      allowed(cell,["id","version"],"handover work");
      return { id:key(cell.id,"handover work"),version:count(cell.version,"handover work version",1,99999) };
    });
    unique(works.map(item=>item.id),"handover work");
    if (row.withdrawn!==undefined && typeof row.withdrawn!=="boolean") {
      throw new Error("handover withdrawal must be a boolean");
    }
    return { kind:row.kind,id,from,to,scope:row.scope,works:works.sort((a,b)=>compare(a.id,b.id)),
      effective:count(row.effective,"handover effective minute"),version,withdrawn:row.withdrawn===true };
  }
  throw new Error("unrecognized entry kind");
}

export function identity(e: Entry | Handover) {
  return (e.kind==="retire" ? e.target : e.kind)+"/"+e.id;
}

export function validate(e: Entry, owner: Institution, p: Policy) {
  if (e.kind==="work") {
    if (!owner.fields.includes(e.field)) return "issuer has no authority for field";
    if (e.affiliations.some(id=>!p.institutions.some(row=>row.id===id))) return "unregistered affiliation";
  }
  return null;
}

export function validateHandover(e: Handover, issuer: string, p: Policy) {
  if (!p.institutions.some(row=>row.id===e.from) || !p.institutions.some(row=>row.id===e.to)) {
    return "handover party is not registered";
  }
  if (e.from===e.to) return "handover requires two distinct institutions";
  if (issuer!==e.from && issuer!==e.to) return "handover issuer must be a party";
  return null;
}
