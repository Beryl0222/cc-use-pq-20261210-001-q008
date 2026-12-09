import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sha } from "../src/stream/sequence.js";
import { files, fold, work } from "./sample.js";

const data=await files();
const cli=new URL("../src/cli.js",import.meta.url).pathname;
const run=(...args:string[])=>JSON.parse(execFileSync(process.execPath,[cli,...args],{encoding:"utf8"}));
const using=["--manifest",data.manifest];
const options=[...using,"--policy",data.policy,"--first","2020","--last","2024"];
const old=join(data.folder,"old.json");
const newer=join(data.folder,"new.json");
try {
  const preview=run("preview",...options,"--cutoff","30","--width","1");
  assert.equal(preview.summary.linkCount,5);
  const first=run("issue",...options,"--cutoff","30","--name","Opening","--out",old);
  const second=run("issue",...options,"--cutoff","36","--width","23","--name","Followup","--out",newer);
  assert.notEqual(first.checksum,second.checksum);
  for (const archive of [old,newer]) {
    const result=run("verify",...using,"--archive",archive,"--width","32768");
    assert.equal(result.verified,true);
  }
  const difference=run("compare","--prior",old,"--archive",newer);
  assert.equal(difference.linkDelta,-3);
  assert.equal(run("balance",...options,"--cutoff","36").balanced,true);
  const proof=run("original",...using,"--archive",old,"--ref","AB")[0];
  const raw=await readFile(join(data.folder,"east.jsons"));
  assert.equal(sha(raw.subarray(proof.location.start,proof.location.end)),proof.location.hash);
  const damage=fold("East","Incomplete",17,[work("Ignored","Math")]).subarray(0,-7);
  const extra=fold("West","Working",19,[work("Visible","Sky",{affiliations:["West"]})]);
  await writeFile(join(data.folder,"mixed.jsons"),Buffer.concat([damage,extra]));
  const manifest=join(data.folder,"inspection.json");
  await writeFile(manifest,JSON.stringify({sources:[
    ...data.selection.map(({label,file})=>({label,file})),
    {label:"mixed",file:"mixed.jsons"},
  ]}));
  const mixed=run("preview","--manifest",manifest,"--policy",data.policy,"--first","2020","--last","2024",
    "--cutoff","30","--width","1");
  assert.deepEqual(mixed.sources.filter((row:{source:string})=>row.source==="mixed")
    .map((row:{state:string})=>row.state),["incomplete","chosen"]);
  assert.equal(mixed.summary.workCount,5);
  console.log(JSON.stringify({first:first.issue,second:second.issue,verified:2,linkDelta:difference.linkDelta,
    evidence:proof.location.file,salvaged:mixed.summary.workCount-preview.summary.workCount}));
} finally {
  await rm(data.folder,{recursive:true,force:true});
}
