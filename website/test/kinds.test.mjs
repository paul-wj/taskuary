// Kinds determine which tasks can be created by hand and which agents can work them.
import test from "node:test";
import assert from "node:assert/strict";
import json from "../../taskuary/kinds.json" with { type: "json" };
import { AGENT_KINDS, KIND_OPTIONS, KINDS, agentWord, kindLabel, shortKind, verdictLabel } from "../src/kinds.js";
import { kindLabel as panelLabel } from "../src/triageVerdict.js";

test("task kinds and agent kinds retain their roles", () => {
  assert.deepEqual(KINDS, ["task", "general", "coding", "reply"]);
  assert.deepEqual(AGENT_KINDS, ["general", "coding"]);
  assert.equal(kindLabel("unknown-kind"), "unknown-kind");
  assert.equal(KIND_OPTIONS, json.kinds);
  for (const k of json.kinds) { assert.equal(kindLabel(k.key), k.label); assert.equal(verdictLabel(k.key), k.verdict); }
  assert.deepEqual([shortKind("coding"), shortKind(""), kindLabel("setup")], ["coding", "your task", "setup"]);
  assert.deepEqual([agentWord("coding"), agentWord("general"), agentWord("task")], ["the coding agent", "the agent", "the agent"]);
  assert.equal(panelLabel, verdictLabel);
  assert.deepEqual(KIND_OPTIONS.filter((o) => o.made === false).map((o) => o.key), ["reply"], "a reply is never made by hand");
});

