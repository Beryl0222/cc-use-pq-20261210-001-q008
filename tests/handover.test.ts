import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "../src/review/report.js";
import { policy } from "../src/corpus/records.js";
import { replay, type Decision } from "../src/corpus/replay.js";
import { buildAuthority, checklist, inspectHandover, pairHandover } from "../src/review/handover.js";
import { cite, fold, original, retire, rule, work } from "./sample.js";

const settings = policy(rule);
const transfer = (target: "work" | "cite", id: string, version: number, mode: "work" | "cite", effective: number) =>
  ({ kind:"transfer", target, id, version, mode, effective });

/** Parse a list of sealed folds into FileResult objects with unique labels. */
let labelCounter = 0;
function books(rows: {issuer:string;issue:string;minute:number;body:unknown[];label?:string}[]) {
  return rows.map((row)=>
    original(row.label ?? row.issuer+"-"+row.issue+"-"+(labelCounter++),
      fold(row.issuer,row.issue,row.minute,row.body)));
}

function stateOf(view: ReturnType<typeof pairHandover>, target: string, id: string) {
  const found = view.rows.find(row=>row.target===target && row.id===id);
  assert.ok(found, "handover row for "+target+"/"+id+" is missing");
  return found;
}

test("matching sealed books take effect; still-counting, withdrawn and mismatched stay queryable", () => {
  const files = books([
    // East currently owns work H and work P.
    { issuer:"East", issue:"Stock", minute:5, body:[
      work("H","Sky",{affiliations:["East"]}),
      work("P","Sky",{affiliations:["East"]}),
    ]},
    // Both sides seal an identical handover for H effective at minute 20.
    { issuer:"East", issue:"HandH", minute:10, body:[transfer("work","H",1,"cite",20)] },
    { issuer:"West", issue:"HandH", minute:11, body:[transfer("work","H",1,"cite",20)] },
    // Only East sealed a book for P: still counting.
    { issuer:"East", issue:"HandP", minute:10, body:[transfer("work","P",1,"work",20)] },
    // Disagreeing effective minutes for work Q.
    { issuer:"East", issue:"HandQ", minute:10, body:[work("Q","Math",{affiliations:["East"]}),
      transfer("work","Q",1,"work",20)] },
    { issuer:"West", issue:"HandQ", minute:11, body:[transfer("work","Q",1,"work",25)] },
  ]);
  const view = pairHandover(settings,files,40);
  assert.equal(stateOf(view,"work","H").state,"matched");
  assert.deepEqual(stateOf(view,"work","H").matched,
    {version:1,mode:"cite",effective:20,retiring:"East",successor:"West"});
  assert.equal(stateOf(view,"work","P").state,"pending");
  const q = stateOf(view,"work","Q");
  assert.equal(q.state,"mismatch");
  assert.deepEqual(q.mismatch,[{field:"effective",retiring:20,successor:25}]);

  // A retired target turns its handover into a withdrawn, still-queryable row.
  const withdrawn = books([
    { issuer:"East", issue:"Stock", minute:5, body:[work("R","Sky",{affiliations:["East"]})] },
    { issuer:"East", issue:"Hand", minute:10, body:[transfer("work","R",1,"work",20)] },
    { issuer:"West", issue:"Hand", minute:11, body:[transfer("work","R",1,"work",20)] },
    { issuer:"East", issue:"Retire", minute:15, body:[retire("R","work")] },
  ]);
  const wView = pairHandover(settings,withdrawn,40);
  assert.equal(stateOf(wView,"work","R").state,"withdrawn");
  assert.equal(stateOf(wView,"work","R").targetActive,false);
});

test("after the effective minute the successor may correct; the retiring side still answers pre-effective corrections", () => {
  const files = books([
    { issuer:"East", issue:"Stock", minute:5, body:[work("H","Sky",{affiliations:["East"]})] },
    { issuer:"East", issue:"Hand", minute:10, body:[transfer("work","H",1,"work",20)] },
    { issuer:"West", issue:"Hand", minute:11, body:[transfer("work","H",1,"work",20)] },
    // Before minute 20 East may still revise its own record.
    { issuer:"East", issue:"Fix", minute:15, body:[work("H","Math",{version:2,affiliations:["East"]})] },
    // After minute 20 West holds correction authority.
    { issuer:"West", issue:"Fix", minute:25, body:[work("H","Sky",{version:3,affiliations:["West"]})] },
    // East trying to revise after the handover is refused.
    { issuer:"East", issue:"Late", minute:26, body:[work("H","Math",{version:4,affiliations:["East"]})] },
  ]);
  const result = replay(settings,files,40,buildAuthority(pairHandover(settings,files,40),
    replay(settings,files,40,null)));
  const h = result.works.get("H")!;
  assert.equal(h.version,3);
  assert.equal(h.location.issuer,"West");
  const decisions = result.outcomes.filter((row:Decision)=>row.reference==="work/H")
    .map((row:Decision)=>row.state);
  assert.deepEqual(decisions,["applied","revised","revised","different_owner"]);

  // A pre-effective correction by East remains answerable: replay at 19 keeps v2 by East.
  const before = inspectHandover(settings,files,19);
  assert.equal(before.corpus.works.get("H")?.version,2);
  assert.equal(before.corpus.works.get("H")?.location.issuer,"East");
});

test("a successor draft arriving before confirmation is never back-dated into authority", () => {
  const files = books([
    { issuer:"East", issue:"Stock", minute:5, body:[work("H","Sky",{affiliations:["East"]})] },
    // West jumps the gun at minute 12 with a v2, before either book is sealed.
    { issuer:"West", issue:"Eager", minute:12, body:[work("H","Sky",{version:2,affiliations:["West"]})] },
    // The two sealed books agree on minute 20.
    { issuer:"East", issue:"Hand", minute:15, body:[transfer("work","H",1,"work",20)] },
    { issuer:"West", issue:"Hand", minute:16, body:[transfer("work","H",1,"work",20)] },
    // West's proper, in-force revision at minute 22.
    { issuer:"West", issue:"Fix", minute:22, body:[work("H","Math",{version:2,affiliations:["West"]})] },
  ]);
  const result = inspectHandover(settings,files,40).corpus;
  const eager = result.outcomes.find(row=>row.minute===12 && row.reference==="work/H")!;
  assert.equal(eager.state,"ahead");
  assert.match(eager.detail ?? "",/not yet in force/);
  // The eager draft did not become the v2 fact; the in-force West revision did.
  assert.equal(result.works.get("H")?.version,2);
  assert.equal(result.works.get("H")?.location.issuer,"West");
  assert.equal(result.works.get("H")?.field,"Math");
});

test("scope mismatch never wrongly rejects retained citations nor releases transferred works", () => {
  const files = books([
    { issuer:"East", issue:"Stock", minute:5, body:[
      work("H","Sky",{affiliations:["East"]}),
      work("K","Sky",{affiliations:["East"]}),
      cite("HK","H","K"),
    ]},
    // Work-only handover of H: citation HK stays with East.
    { issuer:"East", issue:"Hand", minute:10, body:[transfer("work","H",1,"work",20)] },
    { issuer:"West", issue:"Hand", minute:11, body:[transfer("work","H",1,"work",20)] },
    // East keeps maintaining its retained citation after the handover.
    { issuer:"East", issue:"CiteFix", minute:25, body:[cite("HK","H","K",{version:2})] },
    // West trying to issue a citation from the work it now owns but did not take.
    { issuer:"West", issue:"CiteGrab", minute:26, body:[cite("HL","H","K")] },
  ]);
  const result = inspectHandover(settings,files,40).corpus;
  const hk = result.outcomes.filter(row=>row.reference==="cite/HK").map(row=>row.state);
  assert.deepEqual(hk,["applied","revised"]);
  const grab = result.outcomes.find(row=>row.reference==="cite/HL")!;
  assert.equal(grab.state,"different_owner");
  assert.equal(result.citations.has("HL"),false);
  // The work itself moved: East can no longer revise H, while West now can.
  const eastFix = books([
    { issuer:"East", issue:"Stock", minute:5, body:[work("H","Sky",{affiliations:["East"]})] },
    { issuer:"East", issue:"Hand", minute:10, body:[transfer("work","H",1,"work",20)] },
    { issuer:"West", issue:"Hand", minute:11, body:[transfer("work","H",1,"work",20)] },
    { issuer:"East", issue:"WorkGrab", minute:25, body:[work("H","Math",{version:2,affiliations:["East"]})] },
    { issuer:"West", issue:"WorkTake", minute:26, body:[work("H","Sky",{version:2,affiliations:["West"]})] },
  ]);
  const grab2 = inspectHandover(settings,eastFix,40).corpus;
  assert.equal(grab2.outcomes.find(row=>row.minute===25)?.state,"different_owner");
  assert.equal(grab2.outcomes.find(row=>row.minute===26)?.state,"revised");
  assert.equal(grab2.works.get("H")?.location.issuer,"West");
});

test("a bundled work handover carries its emitted citations to the successor", () => {
  const files = books([
    { issuer:"East", issue:"Stock", minute:5, body:[
      work("H","Sky",{affiliations:["East"]}),
      work("K","Sky",{affiliations:["East"]}),
      cite("HK","H","K"),
    ]},
    // mode "cite": the work and the citations it emits move together.
    { issuer:"East", issue:"HandBundle", minute:10, body:[transfer("work","H",1,"cite",20)] },
    { issuer:"West", issue:"HandBundle", minute:11, body:[transfer("work","H",1,"cite",20)] },
    { issuer:"West", issue:"CiteFix", minute:25, body:[cite("HK","H","K",{version:2})] },
  ]);
  const result = inspectHandover(settings,files,40).corpus;
  assert.equal(result.citations.get("HK")?.version,2);
  assert.equal(result.citations.get("HK")?.location.issuer,"West");
  // An explicit citation-only handover moves just that citation.
  const explicit = books([
    { issuer:"East", issue:"Stock", minute:5, body:[
      work("H","Sky",{affiliations:["East"]}), work("K","Sky",{affiliations:["East"]}),
      cite("HK","H","K"),
    ]},
    { issuer:"East", issue:"HandCite", minute:10, body:[transfer("cite","HK",1,"cite",20)] },
    { issuer:"West", issue:"HandCite", minute:11, body:[transfer("cite","HK",1,"cite",20)] },
    { issuer:"West", issue:"CiteFix", minute:25, body:[cite("HK","H","K",{version:2})] },
  ]);
  const explicitResult = inspectHandover(settings,explicit,40).corpus;
  assert.equal(explicitResult.citations.get("HK")?.location.issuer,"West");
  // The work stayed behind, so East still owns it.
  assert.equal(explicitResult.works.get("H")?.location.issuer,"East");
});

test("a premature citation draft is refused as ahead under both bundled and work-only scopes", () => {
  const build = (mode: "work" | "cite") => books([
    { issuer:"East", issue:"Stock", minute:5, body:[
      work("H","Sky",{affiliations:["East"]}), work("K","Sky",{affiliations:["East"]}),
      cite("HK","H","K"),
    ]},
    { issuer:"East", issue:"HandPrem", minute:10, body:[transfer("work","H",1,mode,20)] },
    { issuer:"West", issue:"HandPrem", minute:11, body:[transfer("work","H",1,mode,20)] },
    // West emits a citation revision at minute 15, before the handover is in force.
    { issuer:"West", issue:"EagerCite", minute:15, body:[cite("HK","H","K",{version:2})] },
  ]);
  // Bundled scope: the citation moves to West, so West's premature draft is "ahead".
  const bundled = inspectHandover(settings,build("cite"),40).corpus;
  const bundledEager = bundled.outcomes.find(row=>row.minute===15 && row.reference==="cite/HK")!;
  assert.equal(bundledEager.state,"ahead");
  assert.equal(bundled.citations.get("HK")?.version,1);
  assert.equal(bundled.citations.get("HK")?.location.issuer,"East");
  // Work-only scope: the citation stays with East even after the handover, so
  // West is simply the wrong owner rather than a premature successor.
  const workOnly = inspectHandover(settings,build("work"),40).corpus;
  const workEager = workOnly.outcomes.find(row=>row.minute===15 && row.reference==="cite/HK")!;
  assert.equal(workEager.state,"different_owner");
  assert.equal(workOnly.citations.get("HK")?.version,1);
  assert.equal(workOnly.citations.get("HK")?.location.issuer,"East");
});

test("checklists redact unhanded content from the successor but let the retiring side reconcile", () => {
  const files = books([
    { issuer:"East", issue:"Stock", minute:5, body:[
      work("H","Sky",{affiliations:["East"],title:"秘密原件 H"}),
      work("Secret","Sky",{affiliations:["East"],title:"从未移交"}),
      work("K","Sky",{affiliations:["East"]}),
      cite("HK","H","K",{evidence:"完整证据链"}),
    ]},
    { issuer:"East", issue:"Hand", minute:10, body:[
      transfer("work","H",1,"work",20),
      transfer("work","Secret",1,"work",20),
    ]},
    { issuer:"West", issue:"Hand", minute:11, body:[transfer("work","H",1,"work",20)] },
  ]);
  const view = pairHandover(settings,files,40);
  const west = checklist(view,"West");
  // West only sees H, which it sealed. It never learns about East-only Secret.
  assert.deepEqual(west.rows.map(row=>row.id),["H"]);
  const row = west.rows[0];
  assert.equal(row.state,"matched");
  assert.equal(row.counterpart,"East");
  assert.equal(row.effective,20);
  // The checklist carries identifiers and metadata, never titles or evidence.
  assert.equal(JSON.stringify(west).includes("秘密原件"),false);
  assert.equal(JSON.stringify(west).includes("完整证据链"),false);
  assert.equal(JSON.stringify(west).includes("Secret"),false);
  // The successor keeps its own frame provenance but not the retiring side's.
  assert.ok(west.rows[0].ownDeclarations[0].location);
  assert.equal("location" in west.rows[0].counterpartDeclarations[0],false);
  assert.deepEqual(Object.keys(west.rows[0].counterpartDeclarations[0]).sort(),
    ["effective","issuer","minute","mode","version"]);

  // The retiring side reconciles every object it sealed, with ids and minutes.
  const east = checklist(view,"East");
  const ids = east.rows.map(row=>row.id).sort();
  assert.deepEqual(ids,["H","Secret"]);
  const secret = east.rows.find(row=>row.id==="Secret")!;
  assert.equal(secret.state,"pending");
  assert.equal(secret.effective,20);
  assert.equal(JSON.stringify(east).includes("秘密原件"),false);
  // The retiring side keeps full provenance on its own books to reconcile.
  assert.ok(east.rows[0].ownDeclarations[0].location.hash);
  assert.throws(()=>checklist(view,"Ghost"),/unknown issuer/);
});

test("three sealed books for one object cannot reconcile into a handover", () => {
  const files = books([
    { issuer:"East", issue:"Stock3", minute:5, body:[work("T","Sky",{affiliations:["East"]})] },
    { issuer:"East", issue:"Hand3", minute:10, body:[transfer("work","T",1,"work",20)] },
    { issuer:"West", issue:"Hand3", minute:11, body:[transfer("work","T",1,"work",20)] },
    { issuer:"North", issue:"Hand3", minute:12, body:[transfer("work","T",1,"work",20)] },
  ]);
  const view = pairHandover(settings,files,40);
  const row = stateOf(view,"work","T");
  assert.equal(row.state,"mismatch");
  assert.equal(row.matched,null);
  // Authority never moves.
  const corpus = inspectHandover(settings,files,40).corpus;
  assert.equal(corpus.works.get("T")?.location.issuer,"East");
});

test("conflicting declarations from one side compete and never transfer authority", () => {
  const files = books([
    { issuer:"East", issue:"Stock", minute:5, body:[work("H","Sky",{affiliations:["East"]})] },
    // East seals two different books for the same object.
    { issuer:"East", issue:"HandA", minute:10, body:[transfer("work","H",1,"work",20)] },
    { issuer:"East", issue:"HandB", minute:10, body:[transfer("work","H",1,"cite",30)] },
    { issuer:"West", issue:"Hand", minute:11, body:[transfer("work","H",1,"work",20)] },
  ]);
  const view = pairHandover(settings,files,40);
  assert.equal(stateOf(view,"work","H").state,"conflict");
  // Authority never moved, so an East revision after minute 20 still applies.
  const withFix = books([
    { issuer:"East", issue:"Stock", minute:5, body:[work("H","Sky",{affiliations:["East"]})] },
    { issuer:"East", issue:"HandA", minute:10, body:[transfer("work","H",1,"work",20)] },
    { issuer:"East", issue:"HandB", minute:10, body:[transfer("work","H",1,"cite",30)] },
    { issuer:"West", issue:"Hand", minute:11, body:[transfer("work","H",1,"work",20)] },
    { issuer:"East", issue:"Fix", minute:25, body:[work("H","Math",{version:2,affiliations:["East"]})] },
  ]);
  const result = inspectHandover(settings,withFix,40).corpus;
  assert.equal(result.works.get("H")?.version,2);
  assert.equal(result.works.get("H")?.location.issuer,"East");
});

test("an archive re-issued after a suspended project reproduces authority from the same evidence", () => {
  const files = books([
    { issuer:"East", issue:"Stock", minute:5, body:[
      work("H","Sky",{affiliations:["East"]}), work("K","Sky",{affiliations:["East"]}),
      cite("HK","H","K"),
    ]},
    { issuer:"East", issue:"Hand", minute:10, body:[transfer("work","H",1,"cite",20)] },
    { issuer:"West", issue:"Hand", minute:11, body:[transfer("work","H",1,"cite",20)] },
    { issuer:"West", issue:"Fix", minute:25, body:[
      work("H","Math",{version:2,affiliations:["West"]}),
      cite("HK","H","K",{version:2}),
    ]},
  ]);
  // Two independent replays from the identical bytes must agree.
  const first = inspect(settings,files,{first:2020,last:2024,cutoff:40});
  const second = inspect(settings,files,{first:2020,last:2024,cutoff:40});
  assert.deepEqual(JSON.stringify(first.network),JSON.stringify(second.network));
  assert.equal(first.corpus.works.get("H")?.location.issuer,"West");
  assert.equal(first.corpus.citations.get("HK")?.location.issuer,"West");
  // Before the effective minute the replay restores East authority deterministically.
  const early = inspect(settings,files,{first:2020,last:2024,cutoff:15});
  assert.equal(early.corpus.works.get("H")?.location.issuer,"East");
  assert.equal(early.handover.rows.find(row=>row.id==="H")?.state,"matched");
});
