import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { AgenticDiscoveryService } from "../dist/api.js";
import { OllamaProvider, finishedParts } from "../dist/ai/providers/OllamaProvider.js";

// The provider always calls Ollama's own address, so fetch is pointed at a small server here.
async function answering(write, run) {
    let sent;
    const server = createServer((request, reply) => {
        let body = "";
        request.on("data", part => body += part).on("end", () => { sent = JSON.parse(body); void write(reply); });
    });
    await new Promise(done => server.listen(0, "127.0.0.1", done));
    const real = globalThis.fetch, log = console.log;
    globalThis.fetch = (url, options) => real(`http://127.0.0.1:${server.address().port}`, options);
    console.log = () => {};
    try { return { value: await run(new OllamaProvider()), sent }; } finally { globalThis.fetch = real; console.log = log; server.close(); server.closeAllConnections(); }
}
const row = (content, more = {}) => JSON.stringify({ message: { content }, done: false, ...more }) + "\n", wait = ms => new Promise(done => setTimeout(done, ms));

test("an answer that comes in pieces is put together, also when a piece is cut inside a letter", async () => {
    const bytes = Buffer.from(row('{"purpose":"caf') + row('é"}') + row("", { done: true, done_reason: "stop" })), cut = bytes.indexOf(Buffer.from("é")) + 1;
    const { value, sent } = await answering(async reply => { reply.write(bytes.subarray(0, cut)); await wait(30); reply.end(bytes.subarray(cut)); }, ollama => ollama.generate("p", { properties: { open: {} } }));
    assert.deepEqual(value, { purpose: "café" });
    assert.equal(sent.stream, true);
    assert.equal(sent.options.num_predict, 3072);
});

test("only silence ends a call, not a long answer", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    // Four pieces, each 100 seconds after the one before: more than the 180 seconds in all.
    const pieces = [row("{"), row('"a":'), row("1}"), row("", { done: true })], real = globalThis.fetch, log = console.log;
    console.log = () => {};
    const body = count => async function* () { for (const piece of pieces.slice(0, count)) { t.mock.timers.tick(100000); yield Buffer.from(piece); } };
    let stopped;
    try {
        globalThis.fetch = async (_url, { signal }) => { signal.addEventListener("abort", () => stopped = signal.reason); return { ok: true, body: body(4)() }; };
        assert.deepEqual(await new OllamaProvider().generate("p"), { a: 1 });
        assert.equal(stopped, undefined);
        globalThis.fetch = (_url, { signal }) => new Promise((_done, fail) => { signal.addEventListener("abort", () => fail(signal.reason)); t.mock.timers.tick(180000); });
        await assert.rejects(new OllamaProvider().generate("p"), /sent nothing for 180 seconds/);
    } finally { globalThis.fetch = real; console.log = log; }
});

test("an answer that is cut off, broken off or an error is not taken for an answer", async () => {
    for (const [text, expected] of [[row('{"a":1', { done: true, done_reason: "length" }), /cut off/], [row('{"a":1}'), /in the middle/], ['{"error":"compute error"}\n', /compute error/]])
        await assert.rejects(answering(async reply => reply.end(text), ollama => ollama.generate("p")), expected);
});

test("an answer that breaks off keeps the parts that were finished", async () => {
    const cut = '{"purpose":"Signs contracts","parts":[{"part":"1","choice":"x, } y"}],"open":[{"decision":"a","today":{"behavior":"b"}},{"decision":"half';
    assert.deepEqual(finishedParts(cut), { purpose: "Signs contracts", parts: [{ part: "1", choice: "x, } y" }], open: [{ decision: "a", today: { behavior: "b" } }] });
    assert.equal(finishedParts('{"purpose":"Si'), undefined);
    const long = async reply => { reply.write(row(cut)); reply.end(row("", { done: true, done_reason: "length" })); };
    await assert.rejects(answering(long, ollama => ollama.generate("p", { properties: { open: {} } })), error => /cut off/.test(error.message) && error.partial.open.length === 1);
});

test("explaining a file is tried once more, for the choices alone, and never fails without a word", async () => {
    const run = async replies => {
        const asked = [], warned = [], warn = console.warn; console.warn = (...text) => warned.push(text.join(" "));
        const provider = { generate: async (prompt, schema) => { asked.push(Object.keys(schema.properties)); const reply = replies.shift(); if (reply instanceof Error) throw reply; return reply; } };
        try { return { reply: await AgenticDiscoveryService.prototype.explain.call({ provider }, "p", ["A#b"], []).catch(error => error), asked, warned }; } finally { console.warn = warn; }
    }, broke = partial => Object.assign(new Error("cut off"), { partial });
    // Choices that were finished are enough.
    assert.equal((await run([broke({ purpose: "P", open: [{ decision: "a" }] })])).asked.length, 1);
    const again = await run([broke({ purpose: "P" }), { open: [{ decision: "a" }] }]);
    assert.deepEqual([again.reply, again.asked[1], again.warned.length], [{ purpose: "P", open: [{ decision: "a" }] }, ["open"], 1]);
    assert.match(String((await run([new Error("no answer"), new Error("still none")])).reply), /still none/);
});
