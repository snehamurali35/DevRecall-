import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DecisionStore } from "../dist/memory/DecisionStore.js";

const record = (id, status = "accepted") => ({
    id, title:"Requirement", category:"data-integrity", considerationId:"atomic-writes",
    reason:"Writes must be atomic", source:{file:"src/OrderService.java",symbol:"demo.OrderService#createOrder()",patternId:"MULTIPLE_PERSISTENCE_CALLS",fingerprint:""},
    status, consequence:"Possible partial writes", condition:null
});

test("serializes concurrent duplicate saves and retains the original decision", async () => {
    const root = await mkdtemp(path.join(tmpdir(),"devrecall-"));
    try {
        const first = new DecisionStore(root), second = new DecisionStore(root);
        const results = await Promise.allSettled([first.save(record("first")), second.save(record("second"))]);
        assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
        assert.equal((await first.load()).decisions.length, 1);
    } finally { await rm(root,{recursive:true,force:true}); }
});
test("old records remain readable and are not silently assigned new intent", async () => {
    const root = await mkdtemp(path.join(tmpdir(),"devrecall-"));
    try {
        const old = record("old");
        delete old.considerationId;
        await writeFile(path.join(root,"decisions.json"), JSON.stringify({schemaVersion:1,decisions:[old]}));
        const store = new DecisionStore(root);
        await store.save(record("new"));
        assert.deepEqual((await store.load()).decisions[0],old);
    } finally { await rm(root,{recursive:true,force:true}); }
});
