import type { FileResult, Fold, Location } from "../stream/folds.js";
import type { Range } from "../stream/sequence.js";
import { compare, unique } from "./fields.js";
import { decode, identity, validate, validateHandover, type Citation, type Current, type Entry, type Handover, type Policy, type Work } from "./records.js";
import { Ownership, processHandovers, type HandoverState } from "./handover.js";

export type Intake = "chosen" | "mirror" | "competition" | "incomplete" | "unregistered";
export interface Source {
  source: string;
  issuer: string | null;
  issue: string | null;
  minute: number | null;
  range: Range;
  state: Intake;
  faults: Fold["faults"];
}
export type DecisionStatus = "applied" | "revised" | "retired" | "invalid" | "duplicate" |
  "conflict" | "different_owner" | "older" | "gap" | "missing" | "transferred" | "premature";
export interface Decision {
  reference: string | null;
  version: number | null;
  location: Location;
  minute: number;
  state: DecisionStatus;
  detail?: string;
  prior?: Location;
}
export interface Corpus {
  works: Map<string,Current<Work>>;
  citations: Map<string,Current<Citation>>;
  outcomes: Decision[];
  sources: Source[];
  loose: {source:string;faults:FileResult["faults"]}[];
  handovers: HandoverState[];
  ownership: Ownership;
}

function collect(files: FileResult[], policy: Policy, until: number) {
  unique(files.map(row=>row.source),"source label");
  const known = new Set(policy.institutions.map(row=>row.id));
  const ordered = files.slice().sort((a,b)=>compare(a.source,b.source));
  const dispositions: Source[] = [];
  const groups = new Map<string,{fold:Fold;source:Source}[]>();
  for (const file of ordered) {
    for (const fold of file.folds) {
      const h = fold.header;
      if (h && h.minute>until) continue;
      const source: Source = { source:file.source,issuer:h?.issuer ?? null,issue:h?.issue ?? null,
        minute:h?.minute ?? null,range:fold.range,state:"incomplete",faults:fold.faults };
      dispositions.push(source);
      if (!h || !fold.accepted) continue;
      if (!known.has(h.issuer)) {
        source.state = "unregistered";
        continue;
      }
      const token = h.issuer+"/"+h.issue;
      const rows = groups.get(token) ?? [];
      rows.push({fold,source});
      groups.set(token,rows);
    }
  }
  const active: Fold[] = [];
  for (const rows of groups.values()) {
    if (rows.some(row=>row.fold.range.hash!==rows[0].fold.range.hash)) {
      for (const row of rows) row.source.state = "competition";
    } else {
      const [first,...mirrors] = rows;
      first.source.state = "chosen";
      active.push(first.fold);
      for (const item of mirrors) item.source.state = "mirror";
    }
  }
  return { dispositions,active, loose:ordered.flatMap(row=>row.faults.length ?
    [{source:row.source,faults:row.faults}]:[]) };
}

function readAccepted(p: Policy, folds: Fold[]) {
  const current: Current<Entry>[] = [];
  const handovers: Current<Handover>[] = [];
  const invalid: Decision[] = [];
  const institutions = new Map(p.institutions.map(row=>[row.id,row]));
  for (const fold of folds) {
    const minute = fold.header!.minute;
    for (const {row,location} of fold.entries) {
      let value: Entry | Handover;
      try {
        value = decode(row);
      } catch (reason) {
        if (!(reason instanceof Error)) throw reason;
        invalid.push({reference:null,version:null,location,minute,state:"invalid",detail:reason.message});
        continue;
      }
      if (value.kind==="handover") {
        const reason = validateHandover(value,location.issuer,p);
        if (reason) {
          invalid.push({reference:identity(value),version:value.version,location,minute,state:"invalid",detail:reason});
        } else {
          handovers.push({...value,minute,location});
        }
        continue;
      }
      const reason = validate(value,institutions.get(location.issuer)!,p);
      if (reason) {
        invalid.push({reference:identity(value),version:value.version,location,minute,state:"invalid",detail:reason});
      } else {
        current.push({...value,minute,location});
      }
    }
  }
  current.sort((a,b)=>a.minute-b.minute || a.version-b.version ||
    compare(identity(a),identity(b)) || compare(a.location.file,b.location.file) || a.location.start-b.location.start);
  return { current, invalid, handovers };
}

interface Slot {
  last: Current<Entry>;
  active: Current<Entry>|null;
}

function candidates(records: Current<Entry>[]) {
  const versions = new Map<string,Set<string>>();
  for (const row of records) {
    const key = contest(row);
    const choices = versions.get(key) ?? new Set();
    choices.add(row.location.issuer+"/"+row.location.hash);
    versions.set(key,choices);
  }
  return versions;
}

function contest(row: Current<Entry>) {
  return [row.minute,identity(row),row.version].join("/");
}

class Book {
  private readonly active = new Map<string,Slot>();
  constructor(private readonly races: ReadonlyMap<string,Set<string>>,
    private readonly ownership: Ownership) {}

  apply(row: Current<Entry>): Decision {
    const reference = identity(row);
    const old = this.active.get(reference);
    const predecessor = old?.last;
    const base = { reference,version:row.version,location:row.location,minute:row.minute,
      ...(predecessor ? {prior:predecessor.location}: {}) };
    const denied = this.ownership.authorize(row);
    if (denied) return {...base,state:denied};
    if (this.races.get(contest(row))!.size>1) return {...base,state:"conflict"};
    if (predecessor && row.version<=predecessor.version) {
      return {...base,state:row.version===predecessor.version && row.location.hash===predecessor.location.hash ?
        "duplicate":"older"};
    }
    if (row.version!==(predecessor?.version ?? 0)+1) return {...base,state:"gap"};
    if (row.kind==="retire" && !old?.active) return {...base,state:"missing"};
    if (row.kind==="cite" && old?.active?.kind==="cite" && old.active.from!==row.from) {
      return {...base,state:"invalid",detail:"a citation cannot change the citing work"};
    }
    const active = row.kind==="retire" ? null:row;
    this.active.set(reference,{last:row,active});
    this.ownership.noteAccepted(row);
    return {...base,state:active ? (predecessor ? "revised":"applied"):"retired"};
  }

  export() {
    const works = new Map<string,Current<Work>>();
    const citations = new Map<string,Current<Citation>>();
    for (const {active} of this.active.values()) {
      if (active?.kind==="work") works.set(active.id,active);
      if (active?.kind==="cite") citations.set(active.id,active);
    }
    return { works,citations };
  }
}

export function replay(policy: Policy, files: FileResult[], until: number): Corpus {
  const {active,dispositions,loose} = collect(files,policy,until);
  const {current,invalid,handovers: records} = readAccepted(policy,active);
  const {states,decisions,confirmed} = processHandovers(records,until);
  const ownership = new Ownership(confirmed);
  const book = new Book(candidates(current),ownership);
  const outcomes = [...invalid,...decisions,...current.map(row=>book.apply(row))];
  return { ...book.export(),outcomes,sources:dispositions,loose,handovers:states,ownership };
}
