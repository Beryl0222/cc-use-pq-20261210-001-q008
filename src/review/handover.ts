import { compare, key } from "../corpus/fields.js";
import type { Current, Policy, Transfer, TransferMode } from "../corpus/records.js";
import { replay, type Authority, type Corpus } from "../corpus/replay.js";
import type { FileResult, Location } from "../stream/folds.js";

export type HandoverState = "matched" | "pending" | "mismatch" | "withdrawn" | "conflict";

/** One sealed declaration (one side of a handover) after intake. */
export interface Declaration {
  issuer: string;
  version: number;
  mode: TransferMode;
  effective: number;
  minute: number;
  location: Location;
}

/**
 * A counterpart declaration as it appears on another party's checklist: the
 * catalogue metadata needed to reconcile, without the full frame provenance
 * (file offsets and frame hash) that would hand over complete raw evidence.
 */
export interface RedactedDeclaration {
  issuer: string;
  version: number;
  mode: TransferMode;
  effective: number;
  minute: number;
}

function redact(declaration: Declaration): RedactedDeclaration {
  const { issuer, version, mode, effective, minute } = declaration;
  return { issuer, version, mode, effective, minute };
}

export type Mismatch =
  | { field: "version"; retiring: number; successor: number }
  | { field: "effective"; retiring: number; successor: number }
  | { field: "mode"; retiring: TransferMode; successor: TransferMode };

export interface HandoverRow {
  target: "work" | "cite";
  id: string;
  state: HandoverState;
  /** Present once the two sealed books agree. */
  matched: {
    version: number;
    mode: TransferMode;
    effective: number;
    retiring: string;
    successor: string;
  } | null;
  mismatch: Mismatch[];
  declarations: Declaration[];
  /** The cited/citing object is no longer active (retired) in the replay. */
  targetActive: boolean;
  /** Whether the retiring side still holds the object at the cutoff. */
  retainedByRetiring: boolean;
}

export interface HandoverView {
  cutoff: number;
  institutions: string[];
  rows: HandoverRow[];
}

type ObjectKey = "work" | "cite";
const objectKey = (t: Transfer): `${ObjectKey}/${string}` => `${t.target}/${t.id}`;

function declarationOf(row: Current<Transfer>): Declaration {
  return {
    issuer: row.location.issuer,
    version: row.version,
    mode: row.mode,
    effective: row.effective,
    minute: row.minute,
    location: row.location,
  };
}

/**
 * Split the accepted handover declarations into one row per object. Declarations
 * from the same issuer for one object compete when they disagree; an identical
 * re-submission is kept as a mirror declaration but never wins on its own.
 */
export function pairHandover(policy: Policy, files: FileResult[], cutoff: number): HandoverView {
  const baseline = replay(policy, files, cutoff, null);
  const transfers = baseline.transfers ?? [];
  const groups = new Map<string, Current<Transfer>[]>();
  for (const transfer of transfers) {
    const token = objectKey(transfer);
    const rows = groups.get(token) ?? [];
    rows.push(transfer);
    groups.set(token, rows);
  }
  const known = new Set(policy.institutions.map(row=>row.id));
  const rows: HandoverRow[] = [];
  for (const [token, group] of [...groups.entries()].sort(([a],[b])=>compare(a,b))) {
    const [target, id] = token.split("/") as [ObjectKey, string];
    const perIssuer = new Map<string, typeof group>();
    for (const transfer of group) {
      const list = perIssuer.get(transfer.location.issuer) ?? [];
      list.push(transfer);
      perIssuer.set(transfer.location.issuer,list);
    }
    const issuers = [...perIssuer.keys()].filter(name=>known.has(name)).sort(compare);
    const conflicts = issuers.filter(name=>{
      const list = perIssuer.get(name)!;
      const sig = new Set(list.map(row=>[row.version,row.mode,row.effective].join("/")));
      return sig.size > 1;
    });
    const declarations = group.slice()
      .sort((a,b)=>compare(a.location.issuer,b.location.issuer) || a.minute-b.minute ||
        a.location.start-b.location.start)
      .map(declarationOf);
    const targetActive = target==="work" ? baseline.works.has(id) : baseline.citations.has(id);
    const current = target==="work" ? baseline.works.get(id) : baseline.citations.get(id);
    const currentIssuer = current?.location.issuer ?? null;

    let state: HandoverState;
    let matched: HandoverRow["matched"] = null;
    const mismatch: Mismatch[] = [];
    if (conflicts.length) {
      state = "conflict";
    } else if (issuers.length < 2) {
      state = "pending";
    } else if (issuers.length > 2) {
      // A sealed handover is exactly two-party; three books cannot reconcile.
      state = "mismatch";
    } else {
      // The issuer that currently holds the object is the retiring side.
      const retiring = issuers.find(name=>name===currentIssuer) ?? issuers[0];
      const successor = issuers.find(name=>name!==retiring)!;
      const a = perIssuer.get(retiring)![0];
      const b = perIssuer.get(successor)![0];
      if (a.version!==b.version) mismatch.push({field:"version",retiring:a.version,successor:b.version});
      if (a.mode!==b.mode) mismatch.push({field:"mode",retiring:a.mode,successor:b.mode});
      if (a.effective!==b.effective) {
        mismatch.push({field:"effective",retiring:a.effective,successor:b.effective});
      }
      if (mismatch.length) {
        state = "mismatch";
      } else {
        state = "matched";
        matched = { version:a.version, mode:a.mode, effective:a.effective, retiring, successor };
      }
    }
    // A handover whose object has been retired cannot complete: it is withdrawn.
    if (!targetActive) state = "withdrawn";
    const retiringNow = matched ? matched.retiring : issuers.find(name=>name===currentIssuer);
    rows.push({
      target, id, state, matched, mismatch, declarations, targetActive,
      retainedByRetiring: currentIssuer!==null && retiringNow!==undefined && currentIssuer===retiringNow,
    });
  }
  return { cutoff, institutions:policy.institutions.map(row=>row.id), rows };
}

interface Event {
  effective: number;
  successor: string;
  mode: TransferMode;
}

/**
 * Build the authority timeline from matched pairs only. Pending, mismatched,
 * withdrawn or conflicting handovers never move authority.
 */
export function buildAuthority(view: HandoverView, corpus: Corpus): Authority {
  const events = new Map<string, Event[]>();
  for (const row of view.rows) {
    if (!row.matched) continue;
    const token = row.target+"/"+row.id;
    const list = events.get(token) ?? [];
    list.push({effective:row.matched.effective, successor:row.matched.successor, mode:row.matched.mode});
    events.set(token,list);
  }
  for (const list of events.values()) {
    list.sort((a,b)=>a.effective-b.effective || compare(a.successor,b.successor));
  }
  const ownerAt = (kind: ObjectKey, id: string, minute: number): string | null => {
    const list = events.get(kind+"/"+id);
    if (!list) return null;
    let current: string | null = null;
    for (const event of list) {
      if (event.effective <= minute) current = event.successor;
      else break;
    }
    return current;
  };
  const owner: Authority["owner"] = (kind, id, minute, from) => {
    if (kind==="work") return ownerAt("work", id, minute);
    // A citation follows an explicit citation handover first. Otherwise it
    // follows the work that emits it: a bundled (mode "cite") handover carries
    // the citation to the successor, while a work-only handover leaves the
    // citation with the retiring institution.
    const direct = ownerAt("cite", id, minute);
    if (direct) return direct;
    if (from) return citationOwnerOfWork(from, minute);
    return null;
  };
  const retiringSide = (workId: string, successor: string): string => {
    const row = view.rows.find(item=>item.target==="work" && item.id===workId &&
      item.matched?.successor===successor);
    return row?.matched?.retiring ?? successor;
  };
  const citationOwnerOfWork = (workId: string, minute: number): string | null => {
    const workEvents = events.get("work/"+workId);
    if (!workEvents) return null;
    let owner: string | null = null;
    for (const event of workEvents) {
      if (event.effective > minute) break;
      // A bundled handover moves the citation; a work-only handover pins the
      // citation to the side that retired from the work.
      owner = event.mode==="cite" ? event.successor : retiringSide(workId,event.successor);
    }
    return owner;
  };
  /** Who will own a citation once the next still-future handover is in force. */
  const citationFutureOfWork = (workId: string, minute: number): string | null => {
    const workEvents = events.get("work/"+workId);
    if (!workEvents) return null;
    const next = workEvents.find(event=>event.effective > minute);
    if (!next) return null;
    return next.mode==="cite" ? next.successor : retiringSide(workId,next.successor);
  };
  const future: Authority["future"] = (kind, id, minute, from) => {
    const direct = (events.get(kind+"/"+id) ?? []).find(event=>event.effective > minute);
    if (direct) return direct.successor;
    if (kind==="cite" && from) return citationFutureOfWork(from, minute);
    return null;
  };
  // Touch corpus so the timeline stays tied to the exact replayed intake.
  void corpus;
  return { owner, future };
}

/** Replay the books with handover-derived authority applied. */
export function inspectHandover(policy: Policy, files: FileResult[], cutoff: number) {
  const view = pairHandover(policy, files, cutoff);
  const baseline = replay(policy, files, cutoff, null);
  const authority = buildAuthority(view, baseline);
  const corpus = replay(policy, files, cutoff, authority);
  return { view, authority, corpus };
}

/**
 * A checklist row as seen by one party. The successor never receives work
 * content or full citation evidence for objects that were not handed over:
 * only catalogue identifiers, scope and handover metadata cross that line.
 */
export interface ChecklistRow {
  target: "work" | "cite";
  id: string;
  state: HandoverState;
  scope: TransferMode | null;
  effective: number | null;
  version: number | null;
  counterpart: string | null;
  /** The party's own sealed declarations, with full frame provenance. */
  ownDeclarations: Declaration[];
  /** The other side's declarations, reduced to reconciliation metadata. */
  counterpartDeclarations: RedactedDeclaration[];
  mismatch: Mismatch[];
  targetActive: boolean;
}

export interface Checklist {
  issuer: string;
  cutoff: number;
  rows: ChecklistRow[];
}

export function checklist(view: HandoverView, issuer: unknown): Checklist {
  const name = key(issuer, "issuer");
  if (!view.institutions.includes(name)) throw new Error("unknown issuer "+name);
  const rows = view.rows.flatMap((row): ChecklistRow[] => {
    const own = row.declarations.filter(declaration=>declaration.issuer===name);
    const other = row.declarations.filter(declaration=>declaration.issuer!==name);
    if (!own.length && !other.length) return [];
    // A party only sees objects in which it participates. A successor that has
    // never sealed a book for an object gets nothing about it.
    if (!own.length) return [];
    return [{
      target: row.target,
      id: row.id,
      state: row.state,
      scope: row.matched?.mode ?? own[0]?.mode ?? null,
      effective: row.matched?.effective ?? own[0]?.effective ?? null,
      version: row.matched?.version ?? own[0]?.version ?? null,
      counterpart: row.matched ? (row.matched.retiring===name ? row.matched.successor : row.matched.retiring) :
        (other[0]?.issuer ?? null),
      ownDeclarations: own,
      counterpartDeclarations: other.map(redact),
      mismatch: row.mismatch,
      targetActive: row.targetActive,
    }];
  });
  return { issuer:name, cutoff:view.cutoff, rows };
}
