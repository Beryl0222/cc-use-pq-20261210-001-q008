import { compare } from "./fields.js";
import { identity, type Current, type Entry, type Handover, type Scope } from "./records.js";
import type { Location } from "../stream/folds.js";
import type { Decision, DecisionStatus } from "./replay.js";

export interface HandoverTerms {
  from: string;
  to: string;
  scope: Scope;
  works: {id:string;version:number}[];
  effective: number;
}

export type HandoverPhase = "pending" | "mismatched" | "revoked" | "confirmed" | "effective";

export interface HandoverState {
  id: string;
  state: HandoverPhase;
  terms: HandoverTerms | null;
  confirmationMinute: number | null;
  offers: {issuer:string;version:number;minute:number;terms:HandoverTerms;location:Location}[];
  records: {issuer:string;version:number;minute:number;withdrawn:boolean;location:Location}[];
}

export interface ConfirmedHandover {
  id: string;
  terms: HandoverTerms;
  confirmationMinute: number;
}

function termsOf(rec: Current<Handover>): HandoverTerms {
  return { from:rec.from, to:rec.to, scope:rec.scope, works:rec.works, effective:rec.effective };
}

function matchOffers(offers: Map<string,Current<Handover>>) {
  if (offers.size!==2) return null;
  const [a,b] = [...offers.values()];
  const terms = termsOf(a);
  if (JSON.stringify(terms)!==JSON.stringify(termsOf(b))) return null;
  if (!offers.has(terms.from) || !offers.has(terms.to)) return null;
  return { terms, confirmationMinute:Math.max(a.minute,b.minute) };
}

export function processHandovers(records: Current<Handover>[], until: number) {
  const decisions: Decision[] = [];
  const races = new Map<string,Set<string>>();
  for (const rec of records) {
    const token = [rec.id,rec.location.issuer,rec.version].join("/");
    const set = races.get(token) ?? new Set<string>();
    set.add(rec.location.hash);
    races.set(token,set);
  }
  const groups = new Map<string,Current<Handover>[]>();
  for (const rec of records) {
    const token = rec.id+"/"+rec.location.issuer;
    const rows = groups.get(token) ?? [];
    rows.push(rec);
    groups.set(token,rows);
  }
  const valid = new Map<string,Current<Handover>[]>();
  for (const rows of groups.values()) {
    rows.sort((a,b)=>a.version-b.version || a.minute-b.minute ||
      compare(a.location.file,b.location.file) || a.location.start-b.location.start);
    let prev: Current<Handover> | null = null;
    for (const rec of rows) {
      const base = { reference:"handover/"+rec.id, version:rec.version, location:rec.location,
        minute:rec.minute, ...(prev ? {prior:prev.location} : {}) };
      if (races.get([rec.id,rec.location.issuer,rec.version].join("/"))!.size>1) {
        decisions.push({...base,state:"conflict"});
        continue;
      }
      if (prev && rec.version<=prev.version) {
        decisions.push({...base,state:rec.version===prev.version && rec.location.hash===prev.location.hash ?
          "duplicate":"older"});
        continue;
      }
      if (rec.version!==(prev?.version ?? 0)+1) {
        decisions.push({...base,state:"gap"});
        continue;
      }
      prev = rec;
      const list = valid.get(rec.id) ?? [];
      list.push(rec);
      valid.set(rec.id,list);
    }
  }
  const states: HandoverState[] = [];
  const confirmed: ConfirmedHandover[] = [];
  for (const id of [...valid.keys()].sort(compare)) {
    const sorted = valid.get(id)!.slice().sort((a,b)=>a.minute-b.minute || a.version-b.version ||
      compare(a.location.issuer,b.location.issuer) || compare(a.location.file,b.location.file) ||
      a.location.start-b.location.start);
    const offers = new Map<string,Current<Handover>>();
    const late = new Set<Current<Handover>>();
    let revoked = false;
    for (const rec of sorted) {
      if (!rec.withdrawn) {
        offers.set(rec.location.issuer,rec);
        continue;
      }
      const standing = matchOffers(offers);
      if (standing && standing.terms.effective<=rec.minute) {
        late.add(rec);
        continue;
      }
      revoked = true;
      offers.clear();
    }
    for (const rec of sorted) {
      decisions.push({ reference:"handover/"+id, version:rec.version, location:rec.location, minute:rec.minute,
        state:late.has(rec) ? "invalid":"applied",
        ...(late.has(rec) ? {detail:"handover already effective"} : {}) });
    }
    const recordList = sorted.map(rec=>({ issuer:rec.location.issuer, version:rec.version, minute:rec.minute,
      withdrawn:rec.withdrawn, location:rec.location }));
    const offerList = [...offers.values()].map(rec=>({ issuer:rec.location.issuer, version:rec.version,
      minute:rec.minute, terms:termsOf(rec), location:rec.location }));
    const matched = matchOffers(offers);
    if (matched) {
      states.push({ id, state:until>=matched.terms.effective ? "effective":"confirmed", terms:matched.terms,
        confirmationMinute:matched.confirmationMinute, offers:offerList, records:recordList });
      confirmed.push({ id, terms:matched.terms, confirmationMinute:matched.confirmationMinute });
    } else {
      const state: HandoverPhase = offers.size===0 && revoked ? "revoked" :
        offers.size===1 ? "pending" : "mismatched";
      states.push({ id, state, terms:null, confirmationMinute:null, offers:offerList, records:recordList });
    }
  }
  return { states, decisions, confirmed };
}

interface FirstAccepted {
  issuer: string;
  minute: number;
}

export class Ownership {
  private readonly byWork = new Map<string,ConfirmedHandover[]>();
  private readonly firstAccepted = new Map<string,FirstAccepted>();
  private readonly citationFrom = new Map<string,string>();

  constructor(confirmed: ConfirmedHandover[]) {
    for (const handover of confirmed) {
      for (const work of handover.terms.works) {
        const list = this.byWork.get(work.id) ?? [];
        list.push(handover);
        this.byWork.set(work.id,list);
      }
    }
    for (const list of this.byWork.values()) {
      list.sort((a,b)=>a.terms.effective-b.terms.effective || compare(a.id,b.id));
    }
  }

  private covering(row: Current<Entry>): ConfirmedHandover[] {
    if (row.kind==="cite") return this.citationCovering(row.from);
    if (row.kind==="retire" && row.target==="cite") {
      const work = this.citationFrom.get(identity(row));
      return work ? this.citationCovering(work) : [];
    }
    return this.byWork.get(row.id) ?? [];
  }

  private citationCovering(work: string) {
    return (this.byWork.get(work) ?? []).filter(row=>row.terms.scope==="works_citations");
  }

  private static walk(list: ConfirmedHandover[], first: FirstAccepted | undefined, minute: number) {
    let owner = first?.issuer ?? null;
    let via: ConfirmedHandover | null = null;
    for (const handover of list) {
      if (minute<handover.terms.effective) break;
      if (first && first.minute<handover.terms.effective && owner===handover.terms.from) {
        owner = handover.terms.to;
        via = handover;
      }
    }
    return { owner, via };
  }

  authorize(row: Current<Entry>): DecisionStatus | null {
    const reference = identity(row);
    if (row.kind==="cite" && !this.citationFrom.has(reference)) this.citationFrom.set(reference,row.from);
    const list = this.covering(row);
    const issuer = row.location.issuer;
    const first = this.firstAccepted.get(reference);
    if (!list.length) return first && first.issuer!==issuer ? "different_owner" : null;
    const { owner, via } = Ownership.walk(list,first,row.minute);
    if (owner===null) return null;
    if (owner===issuer) return via && row.minute<via.confirmationMinute ? "premature" : null;
    // The issuer is a designated successor whose turn has not started at this minute.
    if (list.some(handover=>handover.terms.to===issuer && row.minute<handover.terms.effective)) {
      return "premature";
    }
    // The issuer held the reference earlier and a confirmed handover moved it away.
    if (first && first.issuer===issuer) return "transferred";
    const former = list.some(handover=>handover.terms.from===issuer && row.minute>=handover.terms.effective &&
      Ownership.walk(list,first,handover.terms.effective).owner===handover.terms.to);
    return former ? "transferred" : "different_owner";
  }

  noteAccepted(row: Current<Entry>) {
    const reference = identity(row);
    if (!this.firstAccepted.has(reference)) {
      this.firstAccepted.set(reference,{ issuer:row.location.issuer, minute:row.minute });
    }
  }

  ownerOf(work: string, minute: number): string | null {
    return Ownership.walk(this.byWork.get(work) ?? [],this.firstAccepted.get("work/"+work),minute).owner;
  }

  ownerOfCitation(citation: string, minute: number): string | null {
    const work = this.citationFrom.get("cite/"+citation);
    const list = work ? this.citationCovering(work) : [];
    return Ownership.walk(list,this.firstAccepted.get("cite/"+citation),minute).owner;
  }

  transferredWork(terms: HandoverTerms, work: string) {
    const first = this.firstAccepted.get("work/"+work);
    return !!first && first.issuer===terms.from && first.minute<terms.effective;
  }

  transferredCitations(terms: HandoverTerms): string[] {
    if (terms.scope!=="works_citations") return [];
    const listed = new Set(terms.works.map(row=>row.id));
    const result: string[] = [];
    for (const [reference,work] of this.citationFrom) {
      if (!listed.has(work)) continue;
      const first = this.firstAccepted.get(reference);
      if (first && first.issuer===terms.from && first.minute<terms.effective) {
        result.push(reference.slice(5));
      }
    }
    return result.sort(compare);
  }
}
