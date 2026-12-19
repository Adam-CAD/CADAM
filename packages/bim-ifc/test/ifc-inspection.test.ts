import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { inspectIfcStepText } from "../src/index.js";

test("inventories IFC4 schema and product entities", async () => {
  const text = await readFile(new URL("./fixtures/minimal.ifc", import.meta.url), "utf8");
  const result = inspectIfcStepText(text);
  assert.equal(result.validStepHeader, true);
  assert.equal(result.schema, "IFC4");
  assert.equal(result.entityCount, 2);
  assert.equal(result.productCount, 1);
  assert.equal(result.entities.find(item => item.type === "IFCWALL")?.count, 1);
});

test("rejects a malformed exchange envelope", () => {
  const result = inspectIfcStepText("#1=IFCWALL();");
  assert.equal(result.validStepHeader, false);
  assert.ok(result.warnings.length > 0);
});
