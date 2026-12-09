import assert from "node:assert/strict";
import { test } from "node:test";
import { graph } from "../src/corpus/graph.js";
import { policy, decode } from "../src/corpus/records.js";
import { replay } from "../src/corpus/replay.js";
import { explain, fieldFilter, inspect, trace } from "../src/review/report.js";
import { balances, cutEdges } from "../src/review/balance.js";
import { collaboration } from "../src/review/collaboration.js";
import { shares } from "../src/review/ledger.js";
import { cite,fold,inputs,original,query,retire,rule,sample,work } from "./sample.js";

test("authorization, revision order and first valid issuer constrain record history", ()=>{
  const data=sample();
  data.push(
    original("invalid",fold("Reader","Unauthorized",20,[work("Invalid","Math"),work("Aff","Sky",{affiliations:["Gone"]})])),
    original("eager",fold("East","Eager",21,[work("A","Sky",{version:3})])),
    original("different",fold("West","Different",22,[work("A","Math",{version:2})])),
    original("change",fold("East","Change",23,[work("A","Math",{version:2}),cite("AB","B","C",{version:2})])),
    original("again",fold("East","Later",24,[work("A","Sky",{version:1})])),
  );
  const result=replay(policy(rule),data,30);
  assert.equal(result.works.get("A")?.version,2);
  assert.equal(result.works.get("A")?.field,"Math");
  assert.equal(result.works.has("Invalid"),false);
  assert.equal(result.works.has("Aff"),false);
  const statuses = result.outcomes.filter(row=>row.reference==="work/A").map(row=>row.state);
  assert.deepEqual(statuses,["applied","gap","different_owner","revised","older"]);
  assert.equal(result.citations.get("AB")?.from,"A");
  assert.ok(result.outcomes.some(row=>row.detail==="a citation cannot change the citing work"));
  assert.deepEqual(result,replay(policy(rule),data.reverse(),30));
});

test("identical fold repeats and competing statements give different outcomes", ()=>{
  const cases=sample();
  const x=inputs()[0];
  const duplicate=original("zMirror",x.bytes);
  const difference=original("zConflict",fold("East","Delivery",10,[work("New","Sky")]));
  const good=replay(policy(rule),[...cases,duplicate],30);
  assert.equal(good.works.get("A")?.location.file,"east");
  assert.equal(good.sources.find(row=>row.source==="zMirror")?.state,"mirror");
  const both=replay(policy(rule),[...cases,duplicate,difference],30);
  assert.equal(both.sources.filter(row=>row.state==="competition").length,3);
  assert.equal(both.works.has("A"),false);
  assert.equal(both.works.has("New"),false);
  assert.equal(both.works.has("C"),true);
  assert.throws(()=>replay(policy(rule),[cases[0],cases[0]],30),/duplicate source label/);
});

test("equal-minute conflict has no preferred winner but an exact replay duplicates", ()=>{
  const records=sample();
  const proposed=(name: string,field: string)=>original(name,fold("East",name,25,[work("A",field,{version:2})]));
  let result=replay(policy(rule),[...records,proposed("One","Sky"),proposed("Two","Math")],30);
  assert.equal(result.works.get("A")?.version,1);
  assert.equal(result.outcomes.filter(row=>row.state==="conflict").length,2);
  result=replay(policy(rule),[...records,proposed("One","Sky"),proposed("Two","Sky")],30);
  assert.equal(result.works.get("A")?.version,2);
  assert.equal(result.outcomes.filter(row=>row.state==="duplicate").length,1);
  const closure=original("Closed",fold("East","Closed",33,[retire("A","work",3)]));
  const all=[...records,proposed("One","Sky"),closure];
  assert.equal(replay(policy(rule),all,33).works.get("A"),undefined);
  assert.equal(replay(policy(rule),all,32).works.get("A")?.version,2);
});

test("directed graph excludes unauthorized and missing links and deduplicates pairs", ()=>{
  const current=inspect(rule,sample(1),query);
  assert.equal(current.summary.linkCount,5);
  assert.deepEqual(current.network.links.map(v=>v.id),["A/B","A/C","C/A","C/Older","D/A"]);
  assert.equal(current.network.links[0].proof.id,"AB");
  assert.deepEqual(current.network.links[0].mirrors.map(r=>r.id),["ABduplicate"]);
  assert.deepEqual(current.network.excluded.map(v=>[v.id,v.reason]),[
    ["BZ","missing_cited_work"],["Foreign","wrong_issuer"],["OA","outside_period"],
  ]);
  assert.equal(current.summary.workCount,4);
  const old=inspect(rule,sample(),{...query,cutoff:36});
  assert.deepEqual(old.network.links.map(v=>v.id),["B/C","C/Older"]);
  assert.deepEqual(cutEdges(old,"A").omitted.map(row=>row.reason),[
    "missing_citing_work","missing_citing_work","missing_citing_work","missing_cited_work",
    "missing_cited_work","missing_citing_work","outside_period",
  ]);
  assert.ok(old.network.excluded.some(row=>row.id==="AC" && row.reason==="missing_citing_work"));
});

test("integer shares and field channels independently reconcile", ()=>{
  const current=inspect(rule,sample(),query);
  assert.deepEqual(shares(["West","East","North","East"]),[
    {institution:"East",units:3334},{institution:"North",units:3333},{institution:"West",units:3333},
  ]);
  assert.deepEqual(fieldFilter(current,"Sky").matrix.map(row=>[row.from,row.to,row.total]),[
    ["Math","Sky",1],["Sky","Math",2],["Sky","Sky",2],
  ]);
  const checks=balances(current.summary);
  assert.equal(checks.balanced,true);
  assert.deepEqual(checks.fields.map(v=>[v.subject,v.workUnits,v.sentUnits,v.receivedUnits]),[
    ["Math",20000,10000,20000],["Sky",20000,40000,30000],
  ]);
  const corrupt=structuredClone(current.summary);
  corrupt.matrix[0].total++;
  corrupt.fields[0].institutions[0].received--;
  const failed=balances(corrupt);
  assert.equal(failed.balanced,false);
  assert.equal(failed.fields[0].status,false);
  assert.ok(failed.matrixDiscrepancies.length>=2);
});

test("explanation and collaboration retain original evidence without counting repeats", ()=>{
  const current=inspect(rule,sample(),query);
  const details=explain(current,"A");
  assert.equal(details.active?.title,'A 研究“引文”😀');
  assert.equal(details.related.length,4);
  assert.equal(details.related[0].mirrors.length,1);
  assert.equal(details.history[0].location.file,"east");
  const partners=collaboration(current,"East",null,1);
  assert.deepEqual(partners.totals,{sole:1,joint:1,all:2,contribution:13334});
  assert.deepEqual(partners.partners.map(row=>[row.id,row.works,row.examples[0].work]),[
    ["North",1,"A"],["West",1,"A"],
  ]);
  assert.deepEqual(collaboration(current,"West","Math",0).partners.map(row=>[row.id,row.omitted]),[["North",1]]);
  assert.throws(()=>collaboration(current,"Foreign",null,1),/unrecognized institution/);
});

test("bounded shortest routes stay deterministic in cycles and include valid older targets", ()=>{
  const current=inspect(rule,sample(),query);
  assert.deepEqual(trace(current,"A",1).map(row=>[row.target,row.depth]),[["B",1],["C",1]]);
  assert.deepEqual(trace(current,"A",3).map(row=>[row.target,row.citations]),[
    ["B",["AB"]],["C",["AC"]],["Older",["AC","CO"]],
  ]);
  assert.throws(()=>trace(current,"Older",2),/outside the measured set/);
  assert.throws(()=>trace(current,"A",13),/route depth/);
  assert.equal(graph(current.corpus,{first:2025,last:2025}).links.length,0);
  assert.throws(()=>decode(cite("Singular","A","A")),/itself/);
});

test("bad issuer dossiers never become proof with a valid checksum", ()=>{
  const source=sample();
  const rogue=original("stranger",fold("Stranger","Report",22,[work("Spoof","Sky"),cite("Alt","A","C")]),1);
  const view=inspect(rule,[...source,rogue],query);
  assert.equal(rogue.folds[0].accepted,true);
  assert.equal(view.corpus.sources.find(row=>row.source==="stranger")?.state,"unregistered");
  assert.equal(view.network.measured.some(row=>row.id==="Spoof"),false);
  assert.equal(view.network.links.some(row=>row.proof.id==="Alt"),false);
  assert.equal(view.summary.workCount,4);
  assert.equal(view.summary.linkCount,5);
  const unrelated=inspect(rule,[],query);
  assert.equal(unrelated.summary.issuable,false);
  assert.equal(balances(unrelated.summary).balanced,true);
});
