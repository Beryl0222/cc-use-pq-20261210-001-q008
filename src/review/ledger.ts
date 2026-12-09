import { compare } from "../corpus/fields.js";
import type { Graph,Link } from "../corpus/graph.js";
import type { Current,Policy,Work } from "../corpus/records.js";

export const UNIT = 10000;

export interface Share {
  institution: string;
  units: number;
}

export function shares(institutions: string[]): Share[] {
  const unique = [...new Set(institutions)].sort(compare);
  if (!unique.length) throw new Error("cannot allocate an empty author list");
  const base = Math.trunc(UNIT/unique.length);
  const remainder = UNIT%unique.length;
  return unique.map((institution,n)=>({institution,units:base+(n<remainder?1:0)}));
}

export function shareWeight(institutions: string[], name: string) {
  return shares(institutions).find(row=>row.institution===name)?.units ?? 0;
}

export interface InstitutionTotals {
  institution: string;
  works: number;
  contributions: number;
  received: number;
  outward: number;
}

interface Tally {
  works: number;
  contribution: number;
  outgoing: number;
  incoming: number;
  offField: number;
  institutions: Map<string,InstitutionTotals>;
}

function starting(): Tally {
  return {works:0,contribution:0,outgoing:0,incoming:0,offField:0,institutions:new Map()};
}

class Ledger {
  private readonly areas = new Map<string,Tally>();

  private area(id: string): Tally {
    const row = this.areas.get(id);
    if (row) return row;
    const created = starting();
    this.areas.set(id,created);
    return created;
  }

  private institution(tally: Tally,id: string) {
    const existing = tally.institutions.get(id);
    if (existing) return existing;
    const fresh = {institution:id,works:0,contributions:0,received:0,outward:0};
    tally.institutions.set(id,fresh);
    return fresh;
  }

  private assign(work: Current<Work>, use:(tally:Tally,row:InstitutionTotals,units:number)=>void) {
    const tally = this.area(work.field);
    for (const {institution,units} of shares(work.affiliations)) {
      use(tally,this.institution(tally,institution),units);
    }
    return tally;
  }

  work(work: Current<Work>) {
    this.assign(work,(tally,row,units)=>{
      row.contributions += units;
      row.works++;
      tally.contribution += units;
    }).works++;
  }

  link(link: Link) {
    this.assign(link.from,(_t,row,units)=>row.outward += units).outgoing++;
    this.assign(link.to,(_t,row,units)=>row.received += units).incoming++;
    if (link.from.field!==link.to.field) this.area(link.from.field).offField++;
  }

  summarize(policy: Policy) {
    return policy.subjects.map(field=>{
      const value = this.area(field.id);
      return {
        field:field.id,
        ready:value.works>=field.minimum,
        minimum:field.minimum,
        works:value.works,
        contribution:value.contribution,
        outgoing:value.outgoing,
        incoming:value.incoming,
        offField:value.offField,
        institutions:[...value.institutions.values()].sort((a,b)=>compare(a.institution,b.institution)),
      };
    });
  }
}

export interface Channel {
  from: string;
  to: string;
  total: number;
  citationIDs: string[];
}

function channels(links: Link[]): Channel[] {
  const result = new Map<string,Channel>();
  for (const link of links) {
    const from = link.from.field;
    const to = link.to.field;
    const id = from+"/"+to;
    const row = result.get(id) ?? {from,to,total:0,citationIDs:[]};
    row.total++;
    row.citationIDs.push(link.proof.id);
    result.set(id,row);
  }
  return [...result.values()].sort((a,b)=>compare(a.from,b.from)||compare(a.to,b.to));
}

export function summarise(policy: Policy,data: Graph) {
  const ledger = new Ledger();
  for (const work of data.measured) ledger.work(work);
  for (const link of data.links) ledger.link(link);
  const fields = ledger.summarize(policy);
  const matrix = channels(data.links);
  if (fields.reduce((total,row)=>total+row.contribution,0)!==data.measured.length*UNIT ||
      matrix.reduce((total,row)=>total+row.total,0)!==data.links.length) {
    throw new Error("ledger does not balance");
  }
  return { fields,matrix,unit:UNIT,workCount:data.measured.length,linkCount:data.links.length,
    issuable:fields.every(row=>row.ready) };
}
