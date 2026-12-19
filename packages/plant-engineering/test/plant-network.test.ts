import test from "node:test";
import assert from "node:assert/strict";
import { checkPlantNetwork, plantNetworkSchema } from "../src/index.js";

const sample = {
  id: "00000000-0000-4000-8000-000000000010",
  projectId: "00000000-0000-4000-8000-000000000001",
  name: "Cooling water network",
  nodes: [
    { id: "P-101", tag: "P-101", kind: "equipment" as const },
    { id: "V-101", tag: "V-101", kind: "valve" as const },
    { id: "HX-101", tag: "HX-101", kind: "equipment" as const }
  ],
  segments: [
    { id: "L-101-A", tag: "CW-101", fromNodeId: "P-101", toNodeId: "V-101", nominalSize: "DN50", pipingClass: "CS150", fluidCode: "CW", designBasisRef: "DB-001" },
    { id: "L-101-B", tag: "CW-102", fromNodeId: "V-101", toNodeId: "HX-101", nominalSize: "DN50", pipingClass: "CS150", fluidCode: "CW", designBasisRef: "DB-001" }
  ]
};

test("accepts a connected P&ID network graph", () => {
  const network = plantNetworkSchema.parse(sample);
  assert.deepEqual(checkPlantNetwork(network).isolatedNodeIds, []);
});

test("rejects a pipe segment with a missing endpoint", () => {
  const result = plantNetworkSchema.safeParse({
    ...sample,
    segments: [{ ...sample.segments[0], toNodeId: "NO-SUCH-NODE" }]
  });
  assert.equal(result.success, false);
});

test("reports disconnected nodes and missing design-basis references", () => {
  const network = plantNetworkSchema.parse({
    ...sample,
    nodes: [...sample.nodes, { id: "TK-101", tag: "TK-101", kind: "equipment" as const }],
    segments: [{ ...sample.segments[0], designBasisRef: undefined }]
  });
  const check = checkPlantNetwork(network);
  assert.deepEqual(check.isolatedNodeIds, ["HX-101", "TK-101"]);
  assert.ok(check.warnings.some(item => item.includes("design-basis")));
});
