import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { preparePayload } from "../src/luna.mjs";
import { compressedDuration } from "../src/audio-duration.mjs";
const tool = {
  type: "function",
  function: {
    name: "lookup",
    parameters: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
    },
  },
};
const chat = {
  model: "gpt-6-luna",
  messages: [{ role: "user", content: "Look up Tokyo" }],
  tools: [tool],
};
test("Plain Chat preserves reasoning and cloud tool requests require Responses", () => {
  const { tools, ...plain } = chat;
  for (const model of ["gpt-6-luna", "gpt-6.2-sol"]) {
    const base = { ...plain, model, reasoning_effort: "medium" };
    assert.equal(
      preparePayload(base, false).payload.reasoning_effort,
      "medium",
    );
    for (const fields of [
      { tools },
      { tool_choice: "required" },
      { messages: [{ role: "assistant", tool_calls: [{ type: "function" }] }] },
      { messages: [{ role: "tool", tool_call_id: "call_1", content: "ok" }] },
    ]) {
      assert.throws(() => preparePayload({ ...base, ...fields }, false), {
        status: 422,
        code: "responses_required",
      });
    }
  }
});
test("Responses function descriptors retain reasoning and normalize tool choice", () => {
  const r = preparePayload(
    {
      model: "gpt-6-luna",
      input: "Lookup",
      tools: [tool],
      tool_choice: { type: "function", function: { name: "lookup" } },
      reasoning: { effort: "low" },
    },
    true,
  );
  assert.equal(r.payload.reasoning.effort, "low");
  assert.equal(r.payload.tools[0].name, "lookup");
  assert.equal(r.payload.tools[0].function, undefined);
  assert.equal(r.payload.tool_choice.name, "lookup");
  assert.throws(
    () =>
      preparePayload(
        {
          model: chat.model,
          input: "hi",
          tools: [tool],
          tool_choice: { type: "function", name: "missing" },
        },
        true,
      ),
    /tool_choice/,
  );
  assert.throws(
    () =>
      preparePayload(
        {
          model: chat.model,
          input: "hi",
          tools: [{ type: "function", function: { name: "bad name" } }],
        },
        true,
      ),
    /name/,
  );
});
const fixtures = JSON.parse(
  await readFile(new URL("./audio-fixtures.json", import.meta.url)),
);
for (const fixture of fixtures)
  test("Frame scan " + fixture.name + " is conservative", () => {
    const bytes = new Uint8Array(Buffer.from(fixture.base64, "base64"));
    const result = compressedDuration(bytes);
    assert.ok(result, fixture.name);
    assert.ok(
      result.milliseconds >= fixture.decoded_ms,
      JSON.stringify(result),
    );
    assert.ok(
      result.milliseconds <= fixture.decoded_ms + 100,
      JSON.stringify(result),
    );
    assert.equal(
      compressedDuration(bytes.slice(0, Math.floor(bytes.length / 2))),
      null,
    );
  });
test("Unsupported and damaged containers fall back", () => {
  for (const bytes of [
    new Uint8Array(),
    new TextEncoder().encode("duration=1"),
    new Uint8Array(4096),
  ])
    assert.equal(compressedDuration(bytes), null);
  const f = fixtures.find((f) => f.name === "m4a");
  const bytes = new Uint8Array(Buffer.from(f.base64, "base64"));
  const i = Buffer.from(bytes).indexOf("stsz");
  assert.ok(i > 0);
  new DataView(bytes.buffer).setUint32(i + 12, 1, false);
  assert.equal(compressedDuration(bytes), null);
});
