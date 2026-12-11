import { compare, key } from "../corpus/fields.js";
import type { HandoverPhase, HandoverState, HandoverTerms } from "../corpus/handover.js";
import type { Scope } from "../corpus/records.js";
import type { Location } from "../stream/folds.js";
import type { Inspection } from "./report.js";

type Role = "incoming" | "outgoing";

interface OfferRow {
  issuer: string;
  version: number;
  minute: number;
  location: Location;
  terms: HandoverTerms;
}

interface SheetRow {
  id: string;
  state: HandoverPhase;
  from: string | null;
  to: string | null;
  scope: Scope | null;
  effective: number | null;
  confirmationMinute: number | null;
  offers: OfferRow[];
  withdrawals: {issuer:string;version:number;minute:number;location:Location}[];
  works: {id:string;listedVersion:number;versionAtTransfer:number|null;transferred:boolean|null}[];
  citations: {id:string;versionAtTransfer:number|null}[];
  workContent: {id:string;version:number;title:string;year:number;field:string;location:Location}[];
  citationContent: {id:string;version:number;from:string;to:string;evidence:string;location:Location}[];
  retainedCitations: {id:string;version:number;from:string;to:string;evidence:string;location:Location}[];
}

function placement(handover: HandoverState, institution: string): Role | null {
  const terms = handover.terms;
  if (terms) {
    if (terms.from===institution) return "outgoing";
    if (terms.to===institution) return "incoming";
    return null;
  }
  const own = handover.offers.find(row=>row.issuer===institution);
  const view = own?.terms ?? handover.offers
    .find(row=>row.terms.from===institution || row.terms.to===institution)?.terms;
  if (!view) return null;
  if (view.from===institution) return "outgoing";
  if (view.to===institution) return "incoming";
  return null;
}

export function handoverSheet(data: Inspection, institution: unknown) {
  const id = key(institution,"institution");
  if (!data.settings.institutions.some(row=>row.id===id)) {
    throw new Error("unrecognized institution "+id);
  }
  const ownership = data.corpus.ownership;
  const cutoff = data.requested.cutoff;

  const versionAt = (reference: string, minute: number) => {
    let version: number | null = null;
    for (const row of data.corpus.outcomes) {
      if (row.reference!==reference || row.minute>=minute || row.version===null) continue;
      if (row.state==="applied" || row.state==="revised" || row.state==="retired") {
        version = Math.max(version ?? 0,row.version);
      }
    }
    return version;
  };

  const rowFor = (handover: HandoverState, role: Role): SheetRow => {
    const terms = handover.terms;
    const works = (terms?.works ?? []).map(row=>({
      id: row.id,
      listedVersion: row.version,
      versionAtTransfer: terms ? versionAt("work/"+row.id,terms.effective) : null,
      transferred: terms ? ownership.transferredWork(terms,row.id) : null,
    }));
    const row: SheetRow = {
      id: handover.id,
      state: handover.state,
      from: terms?.from ?? null,
      to: terms?.to ?? null,
      scope: terms?.scope ?? null,
      effective: terms?.effective ?? null,
      confirmationMinute: handover.confirmationMinute,
      offers: handover.offers.map(offer=>({ issuer:offer.issuer, version:offer.version,
        minute:offer.minute, location:offer.location, terms:offer.terms })),
      withdrawals: handover.records.filter(rec=>rec.withdrawn)
        .map(rec=>({ issuer:rec.issuer, version:rec.version, minute:rec.minute, location:rec.location })),
      works,
      citations: terms ? ownership.transferredCitations(terms)
        .map(citation=>({ id:citation, versionAtTransfer:versionAt("cite/"+citation,terms.effective) })) : [],
      workContent: [],
      citationContent: [],
      retainedCitations: [],
    };
    if (!terms || role==="incoming") {
      // The successor's sheet carries identifiers, versions and minutes only: no work
      // content and no citation evidence beyond what the handover itself lists.
      return row;
    }
    row.workContent = works.flatMap(work=>{
      const current = data.corpus.works.get(work.id);
      return current && current.location.issuer===id ?
        [{ id:current.id, version:current.version, title:current.title, year:current.year,
          field:current.field, location:current.location }] : [];
    });
    row.citationContent = row.citations.flatMap(citation=>{
      const current = data.corpus.citations.get(citation.id);
      return current && current.location.issuer===id ?
        [{ id:current.id, version:current.version, from:current.from, to:current.to,
          evidence:current.evidence, location:current.location }] : [];
    });
    const listed = new Set(terms.works.map(work=>work.id));
    row.retainedCitations = [...data.corpus.citations.values()]
      .filter(citation=>listed.has(citation.from) && citation.location.issuer===id &&
        ownership.ownerOfCitation(citation.id,cutoff)===id)
      .map(citation=>({ id:citation.id, version:citation.version, from:citation.from, to:citation.to,
        evidence:citation.evidence, location:citation.location }))
      .sort((a,b)=>compare(a.id,b.id));
    return row;
  };

  const incoming: SheetRow[] = [];
  const outgoing: SheetRow[] = [];
  for (const handover of data.corpus.handovers) {
    const role = placement(handover,id);
    if (role==="incoming") incoming.push(rowFor(handover,"incoming"));
    else if (role==="outgoing") outgoing.push(rowFor(handover,"outgoing"));
  }
  return { institution:id, cutoff, incoming, outgoing };
}
