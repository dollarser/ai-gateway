import { test } from "node:test";
import assert from "node:assert/strict";
import { lunaCost } from "../src/budgets.mjs";
import { preparePayload, lunaCatalogForUser } from "../src/luna.mjs";
const url = "https://example.com/image.png";
function payload(parts) {
  return { model: "gpt-6-luna", input: [{ role: "user", content: parts }] };
}
const part = (u = url, detail = "auto") => ({
  type: "input_image",
  image_url: u,
  detail,
});
test("Responses vision passes images intact and reserves tokens separately", () => {
  for (const detail of ["auto", "low", "high", "original"]) {
    for (const u of [url, "data:image/png;base64," + "AAAA".repeat(100000)]) {
      const p = payload([part(u, detail)]);
      const r = preparePayload(p);
      assert.deepEqual(r.payload.input, p.input);
      assert.ok(r.inputBound > 100000 && r.inputBound < 110000);
      assert.equal(r.reservation, r.inputBound + r.max);
    }
  }
  const r = preparePayload(payload([part(), part()]));
  assert.ok(r.inputBound > 200000 && r.inputBound < 210000);
  const eight = preparePayload(
    payload(Array.from({ length: 8 }, () => part())),
  );
  assert.ok(eight.inputBound > 800000);
  assert.throws(
    () => preparePayload(payload(Array.from({ length: 9 }, () => part()))),
    { status: 413, code: "too_many_images" },
  );
});
test("Responses vision rejects malformed images and unsupported sources", () => {
  for (const u of [
    "http://example.com/a",
    "file:///a",
    "https://user:password@example.com/a",
    "data:image/svg+xml;base64,AAAA",
    "data:image/png;base64,",
    "data:image/png;base64,A===",
    "data:image/png;base64,A",
    "not a URL",
  ]) {
    assert.throws(() => preparePayload(payload([part(u)])));
  }
  assert.throws(() =>
    preparePayload(payload([{ type: "image_url", image_url: { url } }])),
  );
  assert.throws(() => preparePayload(payload([part(url, "invalid")])));
  const p = payload([part()]);
  p.input[0].role = "assistant";
  assert.throws(() => preparePayload(p));
  assert.throws(() =>
    preparePayload(payload([{ type: "input_file", file_id: "file-hidden" }])),
  );
  assert.throws(
    () =>
      preparePayload(
        payload([
          {
            type: "input_text",
            text: "x".repeat(1000000),
          },
          part(),
        ]),
      ),
    { status: 413, code: "input_estimate_too_large" },
  );
});
test("Luna catalog advertises image input and text output", () => {
  const model = lunaCatalogForUser(
    { luna_monthly_tokens: 1000000 },
    { OPENAI_API_KEY: "test" },
  ).data[0];
  assert.deepEqual(model.architecture.input_modalities, ["text", "image"]);
  assert.deepEqual(model.architecture.output_modalities, ["text"]);
});

test("Long context rates apply to the entire request above the threshold", () => {
  const usage = { input: 272000, output: 1000, cached: 1000, writes: 1000 };
  assert.equal(lunaCost(usage), 27000000 + 10000 + 125000 + 500000);
  assert.equal(
    lunaCost({ ...usage, input: 272001 }),
    (27000100 + 10000 + 125000) * 2 + 750000,
  );
});
