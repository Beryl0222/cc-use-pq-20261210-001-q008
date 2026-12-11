import { allowed, compare, count, key, object } from "../corpus/fields.js";
import { graph, routes } from "../corpus/graph.js";
import { policy, type Policy } from "../corpus/records.js";
import { replay } from "../corpus/replay.js";
import type { FileResult, Location } from "../stream/folds.js";
import { shares, summarise } from "./ledger.js";

export interface Query {
  first: number;
  last: number;
  cutoff: number;
}

export function query(raw: unknown): Query {
  const row = object(raw,"request");
  allowed(row,["first","last","cutoff"],"request");
  const first = count(row.first,"first year",1900,2300);
  return { first,last:count(row.last,"last year",first,2300),cutoff:count(row.cutoff,"received through") };
}

export function inspect(rules: unknown, files: FileResult[], value: unknown) {
  const settings = policy(rules);
  const requested = query(value);
  const corpus = replay(settings,files,requested.cutoff);
  const network = graph(corpus,requested);
  return { settings,requested,corpus,network,summary:summarise(settings,network) };
}

export type Inspection = ReturnType<typeof inspect>;

export interface EvidenceRow {
  type: "work" | "cite" | "mirror";
  id: string;
  location: Location;
}

export function citations(data: Inspection) {
  const seen = new Map<string,EvidenceRow>();
  const collect = (type: EvidenceRow["type"],id: string,location: Location)=>{
    const identity = location.file+"/"+location.start;
    if (!seen.has(identity)) seen.set(identity,{type,id,location});
  };
  for (const work of data.network.measured) collect("work",work.id,work.location);
  for (const edge of data.network.links) {
    collect("work",edge.from.id,edge.from.location);
    collect("work",edge.to.id,edge.to.location);
    collect("cite",edge.proof.id,edge.proof.location);
    for (const mirror of edge.mirrors) collect("mirror",mirror.id,mirror.location);
  }
  return [...seen.values()].sort((a,b)=>compare(a.location.file,b.location.file) || a.location.start-b.location.start);
}

export function explain(data: Inspection, id: unknown) {
  const workID = key(id,"work");
  const work = data.corpus.works.get(workID);
  const view = {
    active:work ?? null,
    shares:work ? shares(work.affiliations) : [],
    related:data.network.links.filter(link=>link.from.id===workID||link.to.id===workID)
      .map(row=>({from:row.from.id,to:row.to.id,proof:row.proof.location,mirrors:row.mirrors.map(e=>e.location)})),
    excluded:data.network.excluded.filter(row=>row.from===workID||row.to===workID),
    history:data.corpus.outcomes.filter(row=>row.reference==="work/"+workID),
  };
  return { workID,...view };
}

export function trace(data: Inspection, root: unknown, countDepth: unknown) {
  return routes(data.network,root,count(countDepth,"route depth",1,12));
}

export function preview(data: Inspection) {
  return {
    request:data.requested,
    summary:data.summary,
    sources:data.corpus.sources,
    loose:data.corpus.loose,
    exclusions:data.network.excluded,
    handovers:data.corpus.handovers.map(row=>({
      id:row.id,
      state:row.state,
      terms:row.terms,
      confirmationMinute:row.confirmationMinute,
      offers:row.offers.map(offer=>({issuer:offer.issuer,minute:offer.minute,terms:offer.terms})),
    })),
  };
}

export function fieldFilter(data: Inspection, field: unknown) {
  const id = key(field,"requested field");
  const match = data.summary.fields.find(row=>row.field===id);
  if (!match) throw new Error("unknown requested field "+id);
  const { period } = data.network;
  const matrix = data.summary.matrix.filter(row=>row.from===id || row.to===id);
  return { field:match, period, cutoff:data.requested.cutoff,matrix };
}

export function settingsOf(data: Inspection): Policy {
  return data.settings;
}
