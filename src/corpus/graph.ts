import { compare, key } from "./fields.js";
import type { Citation, Current, Work } from "./records.js";
import type { Corpus } from "./replay.js";

export interface Period {
  first: number;
  last: number;
}
export interface Link {
  id: string;
  from: Current<Work>;
  to: Current<Work>;
  proof: Current<Citation>;
  mirrors: Current<Citation>[];
}
export interface Excluded {
  id: string;
  from: string;
  to: string;
  reason: "missing_citing_work" | "missing_cited_work" | "wrong_issuer" | "outside_period";
  proof: Current<Citation>;
}

export interface Graph {
  period: Period;
  measured: Current<Work>[];
  links: Link[];
  excluded: Excluded[];
}

export function inPeriod(work: Current<Work>, interval: Period) {
  return work.year>=interval.first && work.year<=interval.last;
}

function absent(cite: Current<Citation>, reason: Excluded["reason"]): Excluded {
  return { id:cite.id,from:cite.from,to:cite.to,reason,proof:cite };
}

function sourceOrder(a:Current<Citation>,b:Current<Citation>) {
  return compare(a.id,b.id);
}

export function graph(corpus: Corpus, window: Period): Graph {
  const measured = [...corpus.works.values()].filter(work=>inPeriod(work,window))
    .sort((a,b)=>compare(a.id,b.id));
  const links = new Map<string,Link>();
  const excluded: Excluded[] = [];
  for (const cite of [...corpus.citations.values()].sort(sourceOrder)) {
    const source = corpus.works.get(cite.from);
    if (!source) {
      excluded.push(absent(cite,"missing_citing_work"));
      continue;
    }
    if (!inPeriod(source,window)) {
      excluded.push(absent(cite,"outside_period"));
      continue;
    }
    const owner = corpus.ownership.ownerOf(cite.from,cite.minute) ?? source.location.issuer;
    if (owner!==cite.location.issuer) {
      excluded.push(absent(cite,"wrong_issuer"));
      continue;
    }
    const dest = corpus.works.get(cite.to);
    if (!dest) {
      excluded.push(absent(cite,"missing_cited_work"));
      continue;
    }
    const id = cite.from+"/"+cite.to;
    const before = links.get(id);
    if (before) {
      before.mirrors.push(cite);
    } else {
      links.set(id,{id,from:source,to:dest,proof:cite,mirrors:[]});
    }
  }
  return { period:window, measured, links:[...links.values()].sort((a,b)=>compare(a.id,b.id)), excluded };
}

export interface Route {
  target: string;
  depth: number;
  works: string[];
  citations: string[];
}

export function routes(data: Graph, start: unknown, maxDepth: number): Route[] {
  const root = key(start,"starting work");
  if (!data.measured.some(row=>row.id===root)) throw new Error("starting work is outside the measured set");
  const next = new Map<string,Link[]>();
  for (const edge of data.links) {
    const rows = next.get(edge.from.id) ?? [];
    rows.push(edge);
    next.set(edge.from.id,rows);
  }
  for (const rows of next.values()) rows.sort((a,b)=>compare(a.to.id,b.to.id));
  const seen = new Set([root]);
  const ready: Route[] = [{ target:root, depth:0, works:[root], citations:[] }];
  for (let index=0;index<ready.length;index++) {
    const current = ready[index];
    if (current.depth===maxDepth) continue;
    for (const edge of next.get(current.target) ?? []) {
      if (seen.has(edge.to.id)) continue;
      seen.add(edge.to.id);
      ready.push({
        target:edge.to.id,
        depth:current.depth+1,
        works:[...current.works,edge.to.id],
        citations:[...current.citations,edge.proof.id],
      });
      if (ready.length>20000) throw new Error("route output exceeds its limit");
    }
  }
  return ready.slice(1).sort((a,b)=>a.depth-b.depth || compare(a.target,b.target));
}
