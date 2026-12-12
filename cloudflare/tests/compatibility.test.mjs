import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { preparePayload } from "../src/luna.mjs";
import { compressedDuration } from "../src/audio-duration.mjs";
const tool = {
  type: "function",
  name: "lookup",
  parameters: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  },
};
test("Responses accepts native function tools and retains reasoning for Sol and Luna", () => {
  for (const model of ["gpt-6.2-sol", "gpt-6-luna"]) {
    const payload = {
      model,
      input: "Look up Tokyo",
      tools: [tool],
      reasoning: { effort: "medium" },
      tool_choice: { type: "function", name: "lookup" },
    };
    const r = preparePayload(payload);
    assert.deepEqual(r.payload.reasoning, payload.reasoning);
    assert.deepEqual(r.payload.tool_choice, payload.tool_choice);
    assert.equal(r.payload.tools[0].name, "lookup");
    assert.throws(
      () =>
        preparePayload({
          ...payload,
          tools: [{ type: "function", function: tool }],
        }),
      /name/,
    );
    assert.throws(
      () =>
        preparePayload({
          ...payload,
          tool_choice: { type: "function", name: "missing" },
        }),
      /tool_choice/,
    );
  }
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
