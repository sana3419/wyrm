import test from "node:test";
import assert from "node:assert/strict";

import {
  extractModelMeta,
  libraryCapabilities,
  mergeModelCapabilities,
} from "../src/core/workbench/provider-catalog.mjs";

test("capability library never invents reasoning support", () => {
  for (const id of ["claude-sonnet-4", "gpt-5", "deepseek-reasoner"]) {
    assert.equal(libraryCapabilities(id).reasoning, undefined, id);
  }
});

test("upstream reasoning, effort map, and max output are preserved", () => {
  const meta = extractModelMeta({
    id: "vendor/model",
    reasoning: true,
    thinking_level_map: { off: "off", low: "low", medium: null, max: "max" },
    max_output_tokens: 64000,
  });
  assert.equal(meta.reasoning, true);
  assert.equal(meta.maxTokens, 64000);
  assert.deepEqual(meta.thinkingLevelMap, { off: "off", low: "low", medium: null, max: "max" });
});

test("manual capability overrides win while discovered maps fill missing fields", () => {
  const manual = mergeModelCapabilities(
    { id: "vendor/model", reasoning: true, thinkingLevelMap: { low: "custom-low" } },
    { thinkingLevelMap: { medium: "medium" } },
  );
  assert.deepEqual(manual.thinkingLevelMap, { low: "custom-low" });

  const discovered = mergeModelCapabilities(
    { id: "vendor/model" },
    { reasoning: true, thinkingLevelMap: { low: "low", high: "high" } },
  );
  assert.equal(discovered.reasoning, true);
  assert.deepEqual(discovered.thinkingLevelMap, { low: "low", high: "high" });
});
