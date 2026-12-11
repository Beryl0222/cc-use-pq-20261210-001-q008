import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pack, parse } from "../src/stream/folds.js";
import type { Policy } from "../src/corpus/records.js";

export const rule: Policy = {
  ledger:"Synthetic",
  institutions:[
    {id:"East",name:"东岸观察站",fields:["Sky","Math"]},
    {id:"West",name:"西岸研究所",fields:["Sky","Math"]},
    {id:"North",name:"北侧工作组",fields:["Sky","Math"]},
    {id:"Reader",name:"只读单位",fields:[]},
  ],
  subjects:[
    {id:"Sky",name:"合成天文示例",minimum:1},
    {id:"Math",name:"合成离散数学",minimum:1},
  ],
};
export const query = {first:2020,last:2024,cutoff:30};

export function work(id: string, field: string, fields: Record<string,unknown> = {}) {
  return {kind:"work",id,field,year:2024,version:1,title:id+" 研究“引文”😀",affiliations:["East"],...fields};
}

export function cite(id: string,from: string,to: string,fields: Record<string,unknown> = {}) {
  return {kind:"cite",id,from,to,version:1,evidence:'来源章 "B" \\ 段',...fields};
}

export function retire(id: string,target: string,version=2,note="已撤回") {
  return {kind:"retire",id,target,version,note};
}

export function handover(id: string,from: string,to: string,works: {id:string;version:number}[],
  fields: Record<string,unknown> = {}) {
  return {kind:"handover",id,from,to,scope:"works",works,effective:20,version:1,...fields};
}

export function fold(issuer: string,issue: string,minute: number,rows: unknown[]) {
  return pack({issuer,issue,minute},rows);
}

export function chunk(raw: Buffer,width: number) {
  const all: Buffer[]=[];
  for (let offset=0;offset<raw.length;offset+=width) all.push(raw.subarray(offset,offset+width));
  return all;
}

export function original(source: string,data: Buffer,width=19) {
  return parse(source,chunk(data,width));
}

export function inputs() {
  const east=fold("East","Delivery",10,[
    work("A","Sky",{affiliations:["West","East","North","East"]}),
    work("B","Math"),
    cite("AB","A","B"),cite("ABduplicate","A","B"),
    cite("AC","A","C"),cite("BZ","B","Z"),
  ]);
  const west=fold("West","Delivery",12,[
    work("C","Sky",{affiliations:["West"]}),
    work("Older","Math",{year:2019,affiliations:["West"]}),
    cite("CA","C","A"),cite("CO","C","Older"),
    cite("OA","Older","A"),cite("Foreign","A","C"),
  ]);
  const north=fold("North","Delivery",14,[
    work("D","Math",{affiliations:["North","West"]}),
    cite("DA","D","A"),
  ]);
  const amendment=fold("East","Retiring",35,[
    retire("A","work"),cite("BC","B","C"),
  ]);
  return [
    { label:"east",file:"east.jsons",bytes:east },
    { label:"west",file:"west.jsons",bytes:west },
    { label:"north",file:"north.jsons",bytes:north },
    { label:"amendment",file:"late.jsons",bytes:amendment },
  ];
}

export function sample(width=19) {
  return inputs().map(row=>original(row.label,row.bytes,width));
}

export async function files() {
  const folder=await mkdtemp(join(tmpdir(),"frontier-ledger-"));
  const selection=inputs();
  const policy=join(folder,"policy.json");
  const manifest=join(folder,"sources.json");
  await Promise.all([
    writeFile(policy,JSON.stringify(rule)),
    writeFile(manifest,JSON.stringify({sources:selection.map(({label,file})=>({label,file}))})),
    ...selection.map(row=>writeFile(join(folder,row.file),row.bytes)),
  ]);
  return {folder,policy,manifest,selection};
}
