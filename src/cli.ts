import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { count,key } from "./corpus/fields.js";
import { policy } from "./corpus/records.js";
import { load,publish,readJSON } from "./stream/files.js";
import { issue,original,verify } from "./review/archive.js";
import { collaboration } from "./review/collaboration.js";
import { revisionRegister } from "./review/revisions.js";
import { balances,cutEdges } from "./review/balance.js";
import { compareIssues } from "./review/compare.js";
import { checklist, pairHandover } from "./review/handover.js";
import { explain,fieldFilter,inspect,preview,trace } from "./review/report.js";

const schema = {
  policy:{type:"string"},
  manifest:{type:"string"},
  first:{type:"string"},
  last:{type:"string"},
  cutoff:{type:"string"},
  width:{type:"string",default:"65536"},
  archive:{type:"string"},
  prior:{type:"string"},
  name:{type:"string"},
  out:{type:"string"},
  ref:{type:"string"},
  field:{type:"string"},
  issuer:{type:"string"},
  institution:{type:"string"},
  examples:{type:"string",default:"3"},
  depth:{type:"string",default:"4"},
} as const;
type Opts=Partial<Record<keyof typeof schema,string>>;
const commands=["preview","explain","route","field","issue","verify","original","compare","partners","balance","edges","revisions","handover"];

function required(args: Opts,key: keyof Opts) {
  const value=args[key];
  if (!value) throw new Error("missing --"+key);
  return value;
}

function decimal(input: string,name: string) {
  if (!/^(0|[1-9][0-9]*)$/.test(input)) throw new Error(name+" needs decimal digits");
  return count(Number(input),name);
}

function write(row: unknown) {
  process.stdout.write(JSON.stringify(row,null,2)+"\n");
}

async function saved(args: Opts, key: "prior"|"archive") {
  return readJSON(required(args,key));
}

export async function run(args: string[]) {
  const [operation,...tail]=args;
  if (!commands.includes(operation)) throw new Error("operations: "+commands.join(", "));
  const {values}=parseArgs({args:tail,options:schema});
  if (operation==="compare") {
    write(compareIssues(await saved(values,"prior"),await saved(values,"archive")));
    return 0;
  }
  const files=await load(required(values,"manifest"),decimal(values.width!,"width"));
  if (operation==="verify") {
    const verification=verify(await saved(values,"archive"),files);
    write(verification);
    return verification.verified ? 0:3;
  }
  if (operation==="original") {
    const exact=original(await saved(values,"archive"),files,required(values,"ref"));
    write(exact);
    return exact.length ? 0:3;
  }

  const rules=await readJSON(required(values,"policy"));
  if (operation==="handover") {
    const cutoff=decimal(required(values,"cutoff"),"knowledge cutoff");
    const view=pairHandover(policy(rules),files,cutoff);
    write(values.issuer ? checklist(view,values.issuer) : view);
    return 0;
  }
  const view=inspect(rules,files,{
    first:decimal(required(values,"first"),"first year"),
    last:decimal(required(values,"last"),"last year"),
    cutoff:decimal(required(values,"cutoff"),"knowledge cutoff"),
  });
  if (operation==="preview") {
    write(preview(view));
    return view.summary.issuable ? 0:2;
  }
  if (operation==="explain") {
    write(explain(view,required(values,"ref")));
    return 0;
  }
  if (operation==="route") {
    write(trace(view,required(values,"ref"),decimal(values.depth!,"depth")));
    return 0;
  }
  if (operation==="field") {
    write(fieldFilter(view,required(values,"field")));
    return 0;
  }
  if (operation==="partners") {
    write(collaboration(view,required(values,"institution"),values.field ?? null,
      decimal(values.examples!,"examples")));
    return 0;
  }
  if (operation==="balance") {
    const checks=balances(view.summary);
    write(checks);
    return checks.balanced ? 0:3;
  }
  if (operation==="edges") {
    write(cutEdges(view,key(required(values,"ref"),"work")));
    return 0;
  }
  if (operation==="revisions") {
    write(revisionRegister(view,values.issuer ?? null));
    return 0;
  }
  const archive=issue(view,required(values,"name"));
  await publish(required(values,"out"),archive);
  write({issue:archive.body.issue,checksum:archive.checksum});
  return 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  run(process.argv.slice(2)).then(code=>{
    process.exitCode=code;
  }).catch((error:unknown)=>{
    process.stderr.write((error instanceof Error ? error.message:String(error))+"\n");
    process.exitCode=1;
  });
}
