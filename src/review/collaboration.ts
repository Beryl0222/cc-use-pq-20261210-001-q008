import { compare, count, key } from "../corpus/fields.js";
import type { Current, Work } from "../corpus/records.js";
import { shareWeight, UNIT } from "./ledger.js";
import type { Inspection } from "./report.js";
import type { Location } from "../stream/folds.js";

interface PartnerRecord {
  id: string;
  works: number;
  fields: Map<string, number>;
  workExamples: { work:string; year:number; location:Location }[];
}

interface Scope {
  institution: string;
  field: string | null;
  limit: number;
}

interface Cohort {
  sole: number;
  joint: number;
  all: number;
  contribution: number;
}

function possible(data: Inspection, institution: string, field: string | null) {
  if (!data.settings.institutions.some(row=>row.id===institution)) {
    throw new Error("unrecognized institution "+institution);
  }
  if (field && !data.settings.subjects.some(row=>row.id===field)) {
    throw new Error("unrecognized field "+field);
  }
}

function relevant(work: Current<Work>,scope: Scope) {
  return work.affiliations.includes(scope.institution) &&
    (scope.field===null || work.field===scope.field);
}

function example(work: Current<Work>) {
  return { work:work.id,year:work.year,location:work.location };
}

class Network {
  private readonly collaboration = new Map<string,PartnerRecord>();
  private readonly totals: Cohort = {sole:0,joint:0,all:0,contribution:0};

  constructor(private readonly scope: Scope) {}

  add(work: Current<Work>) {
    if (!relevant(work,this.scope)) return;
    this.totals.all++;
    this.totals.contribution += shareWeight(work.affiliations,this.scope.institution);
    const partners = work.affiliations.filter(name=>name!==this.scope.institution);
    if (!partners.length) {
      this.totals.sole++;
      return;
    }
    this.totals.joint++;
    for (const id of partners) this.participated(id,work);
  }

  private participated(id: string,work: Current<Work>) {
    const row: PartnerRecord = this.collaboration.get(id) ?? {id,works:0,fields:new Map(),workExamples:[]};
    row.works++;
    row.fields.set(work.field,(row.fields.get(work.field) ?? 0)+1);
    if (row.workExamples.length<this.scope.limit) row.workExamples.push(example(work));
    this.collaboration.set(id,row);
  }

  output() {
    const partners=[...this.collaboration.values()].sort((a,b)=>b.works-a.works || compare(a.id,b.id));
    return {
      totals:this.totals,
      shareUnit:UNIT,
      partners:partners.map(row=>({
        id:row.id,works:row.works,fields:[...row.fields].sort(([a],[b])=>compare(a,b))
          .map(([field,works])=>({field,works})),
        examples:row.workExamples,
        omitted:row.works-row.workExamples.length,
      })),
    };
  }
}

export function collaboration(data: Inspection, institution: unknown, field: unknown, limit: unknown) {
  const scope: Scope = {
    institution:key(institution,"institution"),
    field:field===null ? null:key(field,"field"),
    limit:count(limit,"example limit",0,50),
  };
  possible(data,scope.institution,scope.field);
  const network = new Network(scope);
  for (const work of data.network.measured) network.add(work);
  return {scope,period:{first:data.requested.first,last:data.requested.last},...network.output()};
}
