import assert from "node:assert/strict";
import test from "node:test";
import { otherLimit, sameBehavior } from "../dist/discovery/AnswerCheck.js";

test("the same rule with another reason is the same behavior, another limit, order or call is not", () => {
    const rule = "Store#store must add the meter to the review queue if the jump is out of range";
    assert.ok(sameBehavior(rule + ". Reason: Bills stay right.", rule + ". Reason: Somebody looks at it."));
    for (const [a, b] of [["A#a must update only if x > LIMIT", "A#a must update only if x >= LIMIT"], ["A#a must call b.save before c.send", "A#a must call b.save after c.send"], ["A#a must call b.save for every order", "A#a must call b.delete for every order"]]) assert.ok(!sameBehavior(a, b), `${a} / ${b}`);
});

test("an answer that is said to fit has the limit that the code has", () => {
    const code = "if (scan.getTime() < parcel.getLastScan()) return;";
    assert.equal(otherLimit("must update only if scan.getTime() is greater than parcel.getLastScan()", code), "scan.getTime() < parcel.getLastScan()");
    for (const fine of ["must update only if scan.getTime() >= parcel.getLastScan()", "must return if parcel.getLastScan() > scan.getTime()", "must update only if a.b() > c.d()"]) assert.equal(otherLimit(fine, code), undefined, fine);
});
