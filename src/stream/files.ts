import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, open, realpath, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { allowed, array, count, key, object, unique } from "../corpus/fields.js";
import { read, type FileResult } from "./folds.js";

export async function readJSON(path: string, limit=16*1024*1024) {
  const file = await open(path,constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const previous = await file.stat({bigint:true});
    if (!previous.isFile() || previous.size>BigInt(limit)) throw new Error("expected bounded JSON "+path);
    const all: Buffer[] = [];
    let length=0;
    for await (const fragment of file.createReadStream({autoClose:false})) {
      all.push(fragment as Buffer);
      length += fragment.length;
      if (length>limit) throw new Error("JSON exceeds its limit");
    }
    const after=await file.stat({bigint:true});
    if (BigInt(length)!==previous.size || previous.size!==after.size ||
       previous.mtimeNs!==after.mtimeNs || previous.ctimeNs!==after.ctimeNs) {
      throw new Error("JSON file changed while being read");
    }
    return JSON.parse(new TextDecoder("utf8",{fatal:true}).decode(Buffer.concat(all))) as unknown;
  } finally {
    await file.close();
  }
}

export function manifest(raw: unknown) {
  const data=object(raw,"manifest");
  allowed(data,["sources"],"manifest");
  const files=array(data.sources,"sources",1,48,value=>{
    const row=object(value,"source file");
    allowed(row,["label","file"],"source file");
    if (typeof row.file!=="string" || row.file.includes("\0") || isAbsolute(row.file) ||
      row.file.split(/[\\/]/).some(name=>!name || name===".." || name===".")) {
      throw new Error("source path must be relative to the manifest");
    }
    return {label:key(row.label,"source label"),file:row.file};
  });
  unique(files.map(row=>row.label),"source label");
  return files;
}

export async function load(path: string,size: unknown) {
  const width=count(size,"read size",1,1024*1024);
  const files=manifest(await readJSON(path,96*1024));
  const directory=await realpath(dirname(path));
  const result: FileResult[]=[];
  let bytes=0;
  for (const item of files) {
    const location=await realpath(join(directory,item.file));
    const checked=relative(directory,location);
    if (!checked || checked===".." || checked.startsWith("../") || isAbsolute(checked)) {
      throw new Error("source resolved outside the manifest directory");
    }
    const loaded=await read(item.label,location,width);
    bytes+=loaded.length;
    if (bytes>80*1024*1024) throw new Error("sources exceed the aggregate limit");
    result.push(loaded);
  }
  return result;
}

export async function publish(path: string,value: unknown) {
  const temporary=join(dirname(path),"."+basename(path)+"."+randomUUID());
  const file=await open(temporary,"wx",0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(value,null,2)+"\n");
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temporary,path);
  } finally {
    await unlink(temporary);
  }
}
