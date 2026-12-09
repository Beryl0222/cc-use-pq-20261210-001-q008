import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_RECORD, RS, Sequence, record, sha, type Unit } from "../src/stream/sequence.js";
import { parse } from "../src/stream/folds.js";
import { chunk, fold, inputs, original, work } from "./sample.js";

function scan(chunks: Buffer[]) {
  const rows: Unit[]=[];
  const seq=new Sequence(unit=>rows.push(unit));
  for (const part of chunks) seq.push(part);
  seq.finish();
  seq.finish();
  return rows;
}

test("every two-way boundary preserves exact raw evidence through Unicode and escaped lines", ()=>{
  const message='鸢尾😀 "甲" \\\\ \n 组件';
  const first=record({message,count:13});
  const second=record({message:"第二条"});
  const volume=Buffer.concat([first,second]);
  const expected=scan([volume]);
  for (let cut=0;cut<=volume.length;cut++) {
    assert.deepEqual(scan([volume.subarray(0,cut),Buffer.alloc(0),volume.subarray(cut)]),expected);
  }
  assert.equal(expected[0].valid,true);
  if (expected[0].valid) assert.deepEqual(expected[0].data,{message,count:13});
  assert.deepEqual(expected[0].range,{start:0,end:first.length,hash:sha(first)});
  assert.deepEqual(expected[1].range,{start:first.length,end:volume.length,hash:sha(second)});
});

test("a malformed record resumes at the next RS and its offset is deterministic", ()=>{
  const abandoned=Buffer.from([RS,65,66]);
  const legal=record({id:"ok"});
  const between=Buffer.from([44,66,87]);
  const tape=Buffer.concat([abandoned,legal,between,legal]);
  const found=scan([tape]);
  assert.deepEqual(found.map(row=>row.valid),[false,true,false,true]);
  assert.deepEqual(found[0].range,{start:0,end:3,hash:sha(abandoned)});
  assert.deepEqual(found[2].range,{start:3+legal.length,end:4+legal.length,hash:sha(between.subarray(0,1))});
  assert.deepEqual(scan(chunk(tape,1)),found);
  assert.deepEqual(scan(chunk(tape,6)),found);
});

test("UTF-8 and length faults cannot silently turn into complete records", ()=>{
  const bad=Buffer.from([RS,34,0xc3,0x28,34,10]);
  const big=Buffer.concat([Buffer.from([RS]),Buffer.alloc(MAX_RECORD+10,65),Buffer.from([10])]);
  const works=record({ok:true});
  const source=Buffer.concat([bad,big,works]);
  const rows=scan(chunk(source,65536));
  assert.deepEqual(rows.map(row=>row.valid),[false,false,true]);
  assert.ok(!rows[0].valid && rows[0].error.includes("UTF-8"));
  assert.ok(!rows[1].valid && rows[1].error.includes("byte limit"));
  assert.equal(rows[1].range.end,bad.length+MAX_RECORD+2);
  assert.equal(rows[2].range.start,bad.length+big.length);
  assert.deepEqual(scan(chunk(source,41)),rows);
});

test("interleaved streams do not share offset, buffered bytes, or termination", ()=>{
  const first=record("混合😀");
  const latter=record("后一个");
  const a: Unit[]=[];
  const b: Unit[]=[];
  const x=new Sequence(row=>a.push(row));
  const y=new Sequence(row=>b.push(row));
  x.push(first.subarray(0,4));
  y.push(latter.subarray(0,7));
  x.push(first.subarray(4));
  y.finish();
  x.finish();
  assert.equal(a.length,1);
  assert.equal(a[0].range.end,first.length);
  assert.equal(a[0].valid,true);
  assert.equal(b.length,1);
  assert.equal(b[0].valid,false);
  assert.equal(b[0].range.end,7);
  assert.throws(()=>y.push(latter.subarray(7)),/already finished/);
});

test("an unclosed delivery cannot contribute, even if adjacent valid folds survive", ()=>{
  const bad=fold("East","Broken",15,[work("M","Sky")]).subarray(0,-12);
  const valid=fold("West","Intact",18,[work("New","Math")]);
  const bytes=Buffer.concat([bad,valid]);
  const result=original("mixed",bytes,1);
  assert.deepEqual(result,original("mixed",bytes,4096));
  assert.deepEqual(result.folds.map(row=>row.accepted),[false,true]);
  assert.equal(result.folds[0].entries.length,0);
  assert.equal(result.folds[0].faults[0].detail,"record was interrupted before LF");
  const entry=result.folds[1].entries[0];
  assert.equal((entry.row as {id:string}).id,"New");
  assert.equal(sha(bytes.subarray(entry.location.start,entry.location.end)),entry.location.hash);
  assert.equal(result.sha256,sha(bytes));
});

test("closed folds reject wrong count and digest, nested openings and record before open", ()=>{
  const bytes=inputs()[0].bytes;
  const last=bytes.lastIndexOf(RS);
  const bad=record({kind:"close",entries:0,digest:"0".repeat(64)});
  const head=record({kind:"open",schema:1,issuer:"East",issue:"Abandoned",minute:8});
  const group=Buffer.concat([record(work("Lost","Sky")),head,bytes.subarray(0,last),bad]);
  const all=original("branch",group,3);
  assert.equal(all.faults[0].detail,"record without opening");
  assert.deepEqual(all.folds.map(row=>row.accepted),[false,false]);
  assert.deepEqual(all.folds[1].faults.map(row=>row.detail),["closing record count differs","closing record digest differs"]);
  assert.ok(all.folds.every(row=>row.entries.length===0));
  assert.equal(parse("empty",[]).folds.length,0);
});
