import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { canonical, issue, original as exact, readArchive, verify } from "../src/review/archive.js";
import { compareIssues } from "../src/review/compare.js";
import { revisionRegister } from "../src/review/revisions.js";
import { inspect } from "../src/review/report.js";
import { load, manifest, publish, readJSON } from "../src/stream/files.js";
import { sha } from "../src/stream/sequence.js";
import { cite, files, fold, inputs, original, query, rule, sample, work } from "./sample.js";

test("issue after a late retirement retains independently replayable history", ()=>{
  const source=sample(1);
  const first=issue(inspect(rule,source,query),"Opening");
  const oldText=canonical(first);
  const second=issue(inspect(rule,source,{...query,cutoff:36}),"Corrected");
  assert.equal(first.body.summary.workCount,4);
  assert.equal(second.body.summary.workCount,3);
  assert.equal(second.body.summary.linkCount,2);
  assert.equal(canonical(first),oldText);
  assert.notEqual(second.checksum,first.checksum);
  assert.equal(verify(first,source.slice(0,3).reverse()).verified,true);
  assert.equal(verify(first,source.slice().reverse()).verified,true);
  assert.equal(verify(second,source).verified,true);
  assert.equal(verify(second,source.slice(0,3)).verified,false);
  const difference=compareIssues(first,second);
  assert.equal(difference.workDelta,-1);
  assert.equal(difference.linkDelta,-3);
  assert.ok(difference.evidence.gained.some(row=>row.id==="BC"));
  assert.ok(difference.evidence.lost.some(row=>row.id==="A"));
  assert.throws(()=>compareIssues(second,first),/earlier and a later issue/);
});

test("provenance follows the exact record and its fold even with a different adjacent fold", ()=>{
  const source=sample(11);
  const report=issue(inspect(rule,source,query),"Initial");
  const proof=exact(report,source,"AB");
  assert.equal(proof.length,1);
  assert.equal(proof[0].type,"cite");
  assert.equal((proof[0].record as {id:string}).id,"AB");
  const old=inputs()[0];
  assert.equal(sha(old.bytes.subarray(proof[0].location.start,proof[0].location.end)),proof[0].location.hash);
  const extra=original("east",Buffer.concat([old.bytes,fold("East","Harmless",52,[])]),1);
  assert.deepEqual(exact(report,[extra,...source.slice(1)],"AB"),proof);
  const changed=original("east",fold("East","Delivery",10,[work("A","Sky"),cite("AB","A","B")]));
  assert.throws(()=>exact(report,[changed,...source.slice(1)],"AB"),/fold is missing/);
  assert.deepEqual(exact(report,source,"Absent"),[]);
});

test("checksums flag edits and rebuilt results detect a recomputed but false archive", ()=>{
  const source=sample();
  const report=issue(inspect(rule,source,query),"Labels");
  const tampered=structuredClone(report);
  tampered.body.summary.fields[0].works++;
  assert.throws(()=>readArchive(tampered),/checksum differs/);
  tampered.checksum=sha(canonical(tampered.body));
  const verifyFalse=verify(tampered,source);
  assert.equal(verifyFalse.verified,false);
  assert.equal(verifyFalse.difference,"body.summary.fields[0].works");
  assert.equal(verifyFalse.actual,report.checksum);
  const fail=verify(report,[]);
  assert.equal(fail.verified,false);
  assert.deepEqual(fail.missing,["Math","Sky"]);
  assert.throws(()=>issue(inspect(rule,[],query),"Unavailable"),/insufficient/);
  assert.throws(()=>readArchive({...report,hidden:"field"}),/does not recognize/);
});

test("revision audit distinguishes a rejected gap, a duplicate and a later approved revision", ()=>{
  const source=sample();
  const gap=original("gap",fold("East","EarlyGap",20,[work("A","Sky",{version:3})]));
  const one=original("one",fold("East","One",21,[work("A","Math",{version:2})]));
  const two=original("two",fold("East","Two",22,[work("A","Math",{version:2})]));
  const wrong=original("wrong",fold("West","Wrong",23,[work("A","Math",{version:3})]));
  const view=inspect(rule,[...source,gap,one,two,wrong],query);
  const audit=revisionRegister(view,null).versions.filter(row=>row.reference==="work/A");
  assert.deepEqual(audit.map(row=>[row.version,row.accepted,row.rejected]),[[1,1,0],[2,1,0],[3,0,2]]);
  assert.deepEqual(audit[1].sources,["East/One","East/Two"]);
  assert.equal(audit[1].latestMinute,22);
  assert.equal(audit[2].latestMinute,23);
  const east=revisionRegister(view,"East").versions.filter(row=>row.reference==="work/A");
  assert.deepEqual(east[2].sources,["East/EarlyGap"]);
  assert.equal(east[2].rejected,1);
  assert.throws(()=>revisionRegister(view,"Absent"),/unknown issuer/);
});

test("manifest inputs stay within its directory and publication cannot overwrite",async t=>{
  const source=await files();
  t.after(()=>rm(source.folder,{recursive:true,force:true}));
  const loaded=await load(source.manifest,1);
  assert.deepEqual(loaded,sample(4096));
  assert.throws(()=>manifest({sources:[{label:"out",file:"../outer"}]}),/relative/);
  assert.throws(()=>manifest({sources:[{label:"dupe",file:"a"},{label:"dupe",file:"b"}]}),/duplicate/);
  const outside=source.folder+"-external";
  await writeFile(outside,"outside");
  t.after(()=>rm(outside,{force:true}));
  await symlink(outside,join(source.folder,"symbolic"));
  const redirected=join(source.folder,"foreign.json");
  await writeFile(redirected,JSON.stringify({sources:[{label:"outside",file:"symbolic"}]}));
  await assert.rejects(()=>load(redirected,16),/outside/);
  const target=join(source.folder,"issue.json");
  const calls=await Promise.allSettled([
    publish(target,{winner:"first"}),
    publish(target,{winner:"second"}),
  ]);
  assert.equal(calls.filter(row=>row.status==="fulfilled").length,1);
  const actual=await readJSON(target) as {winner:string};
  assert.ok(["first","second"].includes(actual.winner));
  await assert.rejects(()=>publish(target,{winner:"overwrite"}),/EEXIST/);
  assert.deepEqual(await readJSON(target),actual);
});

test("public CLI supports review, verify, originals, relations and balanced summaries",async t=>{
  const fixture=await files();
  t.after(()=>rm(fixture.folder,{recursive:true,force:true}));
  const path=new URL("../src/cli.js",import.meta.url).pathname;
  const inputs=["--manifest",fixture.manifest];
  const options=[...inputs,"--policy",fixture.policy,"--first","2020","--last","2024","--cutoff","30"];
  const run=(...args:string[])=>JSON.parse(execFileSync(process.execPath,[path,...args],{encoding:"utf8"}));
  const selected=run("preview",...options,"--width","1");
  assert.equal(selected.summary.workCount,4);
  assert.equal(selected.summary.linkCount,5);
  const previous=join(fixture.folder,"opening.json");
  const issued=run("issue",...options,"--name","Opening","--out",previous);
  const bytes=await readFile(previous);
  assert.match(issued.checksum,/^[0-9a-f]{64}$/);
  assert.equal(run("verify",...inputs,"--archive",previous,"--width","19").verified,true);
  assert.equal(run("original",...inputs,"--archive",previous,"--ref","A")[0].location.file,"east");
  assert.equal(run("route",...options,"--ref","A","--depth","2").length,3);
  assert.equal(run("partners",...options,"--institution","East").totals.joint,1);
  assert.equal(run("edges",...options,"--ref","A").connected.length,4);
  assert.equal(run("balance",...options).balanced,true);
  assert.ok(run("revisions",...options,"--issuer","East").versions.length>=6);
  const duplicate=spawnSync(process.execPath,[path,"issue",...options,"--name","Different","--out",previous]);
  assert.equal(duplicate.status,1);
  assert.match(duplicate.stderr.toString(),/EEXIST/);
  assert.deepEqual(await readFile(previous),bytes);
  const unknown=spawnSync(process.execPath,[path,"original",...inputs,"--archive",previous,"--ref","Gone"]);
  assert.equal(unknown.status,3);
  assert.deepEqual(JSON.parse(unknown.stdout.toString()),[]);
  const empty=spawnSync(process.execPath,[path,"preview",...options.slice(0,-1),"0"]);
  assert.equal(empty.status,2);
  assert.equal(JSON.parse(empty.stdout.toString()).summary.issuable,false);
});
