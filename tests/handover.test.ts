import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { policy } from "../src/corpus/records.js";
import { replay } from "../src/corpus/replay.js";
import { issue, verify } from "../src/review/archive.js";
import { handoverSheet } from "../src/review/handover.js";
import { inspect, preview } from "../src/review/report.js";
import { cite, fold, handover, original, query, retire, rule, work } from "./sample.js";

const base = () => [
  original("east",fold("East","Delivery",10,[
    work("A","Sky",{title:"移交作品标题"}),
    work("B","Math",{title:"未移交作品"}),
    cite("AB","A","B",{evidence:"保留的引文证据"}),
  ])),
  original("west",fold("West","Delivery",10,[work("C","Sky",{affiliations:["West"]})])),
];

const offer = (issuer: string,minute: number,fields: Record<string,unknown> = {}) =>
  original(issuer+"Offer"+minute,fold(issuer,"Handover",minute,[
    handover("H1","East","West",[{id:"A",version:1}],fields),
  ]));

test("retirement rights follow the handover for works and, when scoped, citations", ()=>{
  const files = [
    ...base(),
    offer("East",12,{scope:"works_citations"}),
    offer("West",14,{scope:"works_citations"}),
    original("eastRetire",fold("East","Retire",22,[retire("A","work",2),retire("AB","cite",2)])),
    original("westRetire",fold("West","Retire",23,[retire("A","work",2),retire("AB","cite",2)])),
  ];
  const result = replay(policy(rule),files,30);
  const states = (file: string) => result.outcomes.filter(row=>row.location.file===file).map(row=>row.state);
  assert.deepEqual(states("eastRetire"),["transferred","transferred"]);
  assert.deepEqual(states("westRetire"),["retired","retired"]);
  assert.equal(result.works.has("A"),false);
  assert.equal(result.citations.has("AB"),false);
});

test("a confirmed handover can be chained onward to a third institution", ()=>{
  const files = [
    ...base(),
    offer("East",12),
    offer("West",14),
    original("westOffer2",fold("West","Handover2",30,[
      handover("H2","West","North",[{id:"A",version:1}],{effective:40}),
    ])),
    original("northOffer2",fold("North","Handover2",32,[
      handover("H2","West","North",[{id:"A",version:1}],{effective:40}),
    ])),
    original("westMid",fold("West","Mid",25,[work("A","Sky",{version:2})])),
    original("westLate",fold("West","Late",45,[work("A","Sky",{version:3})])),
    original("northTake",fold("North","Take",46,[work("A","Sky",{version:3,title:"第三机构修订"})])),
  ];
  const result = replay(policy(rule),files,50);
  assert.equal(result.outcomes.find(row=>row.location.file==="westMid")?.state,"revised");
  assert.equal(result.outcomes.find(row=>row.location.file==="westLate")?.state,"transferred");
  assert.equal(result.works.get("A")?.location.issuer,"North");
  assert.equal(result.works.get("A")?.title,"第三机构修订");
});

test("a handover cannot give away works the source never maintained", ()=>{
  const files = [
    original("north",fold("North","Delivery",10,[work("N","Sky",{affiliations:["North"]})])),
    ...base(),
    original("eastOffer9",fold("East","Handover",12,[handover("H9","East","West",[{id:"N",version:1}])])),
    original("westOffer9",fold("West","Handover",14,[handover("H9","East","West",[{id:"N",version:1}])])),
    original("westTry",fold("West","Try",25,[work("N","Sky",{version:2})])),
  ];
  const result = replay(policy(rule),files,30);
  assert.equal(result.handovers.find(row=>row.id==="H9")?.state,"effective");
  assert.equal(result.works.get("N")?.location.issuer,"North");
  assert.equal(result.outcomes.find(row=>row.location.file==="westTry")?.state,"different_owner");
  const sheet = handoverSheet(inspect(rule,files,{...query,cutoff:30}),"West");
  assert.deepEqual(sheet.incoming[0].works.map(row=>[row.id,row.transferred]),[["N",false]]);
});

test("a matched handover moves correction rights at the effective minute, versions continue", ()=>{
  const files = [
    ...base(),
    offer("East",12),
    offer("West",14),
    original("eastMid",fold("East","Mid",16,[work("A","Sky",{version:2})])),
    original("eastOver",fold("East","Over",21,[work("A","Sky",{version:3,title:"旧机构越权"})])),
    original("westTake",fold("West","Take",22,[
      work("A","Sky",{version:3,title:"新机构修订"}),
      cite("AB","A","B",{version:2,evidence:"新机构证据"}),
    ])),
    original("eastKeep",fold("East","Keep",24,[cite("AB","A","B",{version:2,evidence:"保留的引文证据"})])),
  ];
  const result = replay(policy(rule),files,30);
  const handoverState = result.handovers.find(row=>row.id==="H1");
  assert.equal(handoverState?.state,"effective");
  assert.equal(handoverState?.confirmationMinute,14);
  assert.equal(result.works.get("A")?.version,3);
  assert.equal(result.works.get("A")?.location.issuer,"West");
  assert.equal(result.works.get("A")?.title,"新机构修订");
  // The old institution's own correction before the effective minute still counts.
  assert.equal(result.outcomes.find(row=>row.location.file==="eastMid")?.state,"revised");
  // Afterwards its work corrections no longer pass, but its retained citation does.
  assert.equal(result.outcomes.find(row=>row.location.file==="eastOver")?.state,"transferred");
  assert.equal(result.outcomes.find(row=>row.location.file==="eastKeep")?.state,"revised");
  assert.equal(result.citations.get("AB")?.location.issuer,"East");
  assert.equal(result.citations.get("AB")?.evidence,"保留的引文证据");
  // A works-only handover does not move the citation to the successor.
  assert.equal(result.outcomes.find(row=>row.reference==="cite/AB" && row.location.file==="westTake")?.state,
    "different_owner");
});

test("a successor draft filed before confirmation is never backdated as approved", ()=>{
  const files = [
    ...base(),
    offer("East",12),
    original("westDraft",fold("West","Draft",25,[work("A","Sky",{version:2,title:"确认前样稿"})])),
    offer("West",28),
    original("westTake",fold("West","Take",29,[work("A","Sky",{version:2,title:"确认后修订"})])),
  ];
  const settled = replay(policy(rule),files,30);
  assert.equal(settled.handovers.find(row=>row.id==="H1")?.state,"effective");
  assert.equal(settled.outcomes.find(row=>row.location.file==="westDraft")?.state,"premature");
  assert.equal(settled.works.get("A")?.location.issuer,"West");
  assert.equal(settled.works.get("A")?.title,"确认后修订");
  const counting = replay(policy(rule),files,26);
  assert.equal(counting.handovers.find(row=>row.id==="H1")?.state,"pending");
  assert.equal(counting.outcomes.find(row=>row.location.file==="westDraft")?.state,"different_owner");
  assert.equal(counting.works.get("A")?.location.issuer,"East");
});

test("works_citations scope moves the works and their issued citations together", ()=>{
  const files = [
    ...base(),
    offer("East",12,{scope:"works_citations"}),
    offer("West",14,{scope:"works_citations"}),
    original("westTake",fold("West","Take",22,[cite("AB","A","B",{version:2,evidence:"新机构证据"})])),
    original("eastOver",fold("East","Over",23,[cite("AB","A","B",{version:3})])),
  ];
  const result = replay(policy(rule),files,30);
  assert.equal(result.citations.get("AB")?.location.issuer,"West");
  assert.equal(result.citations.get("AB")?.version,2);
  assert.equal(result.outcomes.find(row=>row.location.file==="eastOver")?.state,"transferred");
  const view = inspect(rule,files,{...query,cutoff:30});
  const link = view.network.links.find(row=>row.id==="A/B");
  assert.equal(link?.proof.location.issuer,"West");
  assert.equal(link?.proof.evidence,"新机构证据");
});

test("mismatched scopes never take effect and the original owner keeps correcting", ()=>{
  const files = [
    ...base(),
    offer("East",12),
    offer("West",14,{scope:"works_citations"}),
    original("westTake",fold("West","Take",22,[work("A","Sky",{version:2})])),
    original("eastKeep",fold("East","Keep",23,[work("A","Sky",{version:2})])),
  ];
  const result = replay(policy(rule),files,30);
  assert.equal(result.handovers.find(row=>row.id==="H1")?.state,"mismatched");
  assert.equal(result.works.get("A")?.location.issuer,"East");
  assert.equal(result.works.get("A")?.version,2);
  assert.equal(result.outcomes.find(row=>row.location.file==="westTake")?.state,"different_owner");
  assert.equal(result.outcomes.find(row=>row.location.file==="eastKeep")?.state,"revised");
});

test("a lone offer stays pending and changes nothing", ()=>{
  const files = [
    ...base(),
    offer("East",12),
    original("westTake",fold("West","Take",13,[work("A","Sky",{version:2})])),
  ];
  const result = replay(policy(rule),files,30);
  assert.equal(result.handovers.find(row=>row.id==="H1")?.state,"pending");
  assert.equal(result.works.get("A")?.location.issuer,"East");
  assert.equal(result.outcomes.find(row=>row.location.file==="westTake")?.state,"different_owner");
  const listed = preview(inspect(rule,files,{...query,cutoff:30})).handovers;
  assert.deepEqual(listed.map(row=>[row.id,row.state]),[["H1","pending"]]);
});

test("withdrawal before the effective minute revokes; a late withdrawal is invalid", ()=>{
  const withdrawn = [
    ...base(),
    offer("East",12),
    offer("West",14),
    original("eastStop",fold("East","Stop",16,[
      handover("H1","East","West",[{id:"A",version:1}],{version:2,withdrawn:true}),
    ])),
    original("westTake",fold("West","Take",22,[work("A","Sky",{version:2})])),
  ];
  let result = replay(policy(rule),withdrawn,30);
  assert.equal(result.handovers.find(row=>row.id==="H1")?.state,"revoked");
  assert.equal(result.works.get("A")?.location.issuer,"East");
  assert.equal(result.outcomes.find(row=>row.location.file==="westTake")?.state,"different_owner");
  const late = [
    ...base(),
    offer("East",12),
    offer("West",14),
    original("eastStop",fold("East","Stop",25,[
      handover("H1","East","West",[{id:"A",version:1}],{version:2,withdrawn:true}),
    ])),
    original("westTake",fold("West","Take",26,[work("A","Sky",{version:2})])),
  ];
  result = replay(policy(rule),late,30);
  assert.equal(result.handovers.find(row=>row.id==="H1")?.state,"effective");
  assert.equal(result.outcomes.find(row=>row.location.file==="eastStop")?.state,"invalid");
  assert.equal(result.works.get("A")?.location.issuer,"West");
});

test("archives issued across a suspended interval recompute with the permissions of their time", ()=>{
  const files = [
    ...base(),
    offer("East",12),
    original("eastDuring",fold("East","During",22,[work("A","Sky",{version:2,title:"暂缓区修订"})])),
    offer("West",28),
    original("westTake",fold("West","Take",29,[work("A","Sky",{version:2,title:"确认后修订"})])),
  ];
  const counting = inspect(rule,files,{...query,cutoff:26});
  assert.equal(counting.corpus.handovers[0]?.state,"pending");
  assert.equal(counting.corpus.works.get("A")?.version,2);
  assert.equal(counting.corpus.works.get("A")?.location.issuer,"East");
  const opened = issue(counting,"During");
  const settled = inspect(rule,files,{...query,cutoff:30});
  assert.equal(settled.corpus.outcomes.find(row=>row.location.file==="eastDuring")?.state,"transferred");
  assert.equal(settled.corpus.works.get("A")?.location.issuer,"West");
  const closed = issue(settled,"Settled");
  assert.notEqual(opened.checksum,closed.checksum);
  assert.equal(verify(opened,files).verified,true);
  assert.equal(verify(closed,files).verified,true);
});

test("the successor sheet hides un-transferred content while the predecessor can reconcile", ()=>{
  const files = [
    ...base(),
    offer("East",12),
    offer("West",14),
    original("westTake",fold("West","Take",22,[work("A","Sky",{version:2,title:"新机构修订"})])),
  ];
  const view = inspect(rule,files,{...query,cutoff:30});
  const successor = handoverSheet(view,"West");
  assert.equal(successor.incoming.length,1);
  assert.equal(successor.incoming[0].state,"effective");
  assert.equal(successor.incoming[0].effective,20);
  assert.equal(successor.incoming[0].confirmationMinute,14);
  assert.deepEqual(successor.incoming[0].works.map(row=>row.id),["A"]);
  assert.equal(successor.incoming[0].works[0].transferred,true);
  assert.deepEqual(successor.incoming[0].citations,[]);
  const leaked = JSON.stringify(successor);
  assert.ok(!leaked.includes("移交作品标题"));
  assert.ok(!leaked.includes("未移交作品"));
  assert.ok(!leaked.includes("保留的引文证据"));
  assert.ok(!leaked.includes("新机构修订"));
  const predecessor = handoverSheet(view,"East");
  assert.equal(predecessor.outgoing.length,1);
  assert.equal(predecessor.outgoing[0].state,"effective");
  assert.equal(predecessor.outgoing[0].effective,20);
  assert.deepEqual(predecessor.outgoing[0].works.map(row=>row.id),["A"]);
  assert.deepEqual(predecessor.outgoing[0].retainedCitations?.map(row=>row.id),["AB"]);
  const kept = JSON.stringify(predecessor);
  assert.ok(kept.includes("保留的引文证据"));
  assert.throws(()=>handoverSheet(view,"Gone"),/unrecognized institution/);
});

test("a works_citations sheet lists transferred citation ids without their evidence", ()=>{
  const files = [
    ...base(),
    offer("East",12,{scope:"works_citations"}),
    offer("West",14,{scope:"works_citations"}),
    original("westTake",fold("West","Take",22,[cite("AB","A","B",{version:2,evidence:"新机构证据"})])),
  ];
  const view = inspect(rule,files,{...query,cutoff:30});
  const successor = handoverSheet(view,"West");
  assert.deepEqual(successor.incoming[0].citations.map(row=>row.id),["AB"]);
  const leaked = JSON.stringify(successor);
  assert.ok(!leaked.includes("保留的引文证据"));
  assert.ok(!leaked.includes("新机构证据"));
  const predecessor = handoverSheet(view,"East");
  assert.deepEqual(predecessor.outgoing[0].citations.map(row=>row.id),["AB"]);
  assert.deepEqual(predecessor.outgoing[0].retainedCitations,[]);
});

test("public CLI generates each party's own reconciliation sheet", async t=>{
  const folder = await mkdtemp(join(tmpdir(),"frontier-handover-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const sources = [
    {label:"east",file:"east.jsons",bytes:fold("East","Delivery",10,[
      work("A","Sky"),work("B","Math"),cite("AB","A","B"),
    ])},
    {label:"eastOffer",file:"offer.jsons",bytes:fold("East","Handover",12,[
      handover("H1","East","West",[{id:"A",version:1}]),
    ])},
    {label:"westOffer",file:"answer.jsons",bytes:fold("West","Handover",14,[
      handover("H1","East","West",[{id:"A",version:1}]),
    ])},
  ];
  await Promise.all([
    writeFile(join(folder,"policy.json"),JSON.stringify(rule)),
    writeFile(join(folder,"sources.json"),
      JSON.stringify({sources:sources.map(({label,file})=>({label,file}))})),
    ...sources.map(row=>writeFile(join(folder,row.file),row.bytes)),
  ]);
  const cli = new URL("../src/cli.js",import.meta.url).pathname;
  const run = (...args: string[]) =>
    JSON.parse(execFileSync(process.execPath,[cli,...args],{encoding:"utf8"}));
  const common = ["--manifest",join(folder,"sources.json"),"--policy",join(folder,"policy.json"),
    "--first","2020","--last","2024","--cutoff","30"];
  const states = run("preview",...common).handovers;
  assert.deepEqual(states.map((row:{id:string;state:string})=>[row.id,row.state]),[["H1","effective"]]);
  const successor = run("handover",...common,"--institution","West");
  assert.equal(successor.incoming[0].id,"H1");
  assert.equal(successor.incoming[0].effective,20);
  const predecessor = run("handover",...common,"--institution","East");
  assert.equal(predecessor.outgoing[0].id,"H1");
  assert.deepEqual(predecessor.outgoing[0].works.map((row:{id:string})=>row.id),["A"]);
});
