import test from "node:test";
import assert from "node:assert/strict";
import { calculateBendAllowance, canCloseShopJob, shopJobSchema } from "../src/index.js";

test("calculates bend allowance from a qualified, supplied K-factor", () => {
  const result = calculateBendAllowance({
    angleDegrees: 90, insideRadius: 4, thickness: 6, kFactor: 0.4,
    unit: "mm", procedureReference: "WP-FORM-014", materialGrade: "PP-H"
  });
  assert.ok(Math.abs(result.bendAllowance - (Math.PI / 2) * 6.4) < 1e-9);
  assert.equal(result.basis, "user-supplied-approved-k-factor");
});

test("requires a procedure reference and valid K-factor", () => {
  assert.throws(() => calculateBendAllowance({
    angleDegrees: 90, insideRadius: 4, thickness: 6, kFactor: 1.2,
    unit: "mm", procedureReference: "WP-1", materialGrade: "PP-H"
  }));
});

test("shop job cannot close without operation evidence and release", () => {
  const job = shopJobSchema.parse({
    jobId: "JOB-101", projectId: "00000000-0000-4000-8000-000000000001",
    partNumber: "DUCT-001", materialGrade: "PP-H", materialLot: "LOT-778",
    drawingRevision: "B", approvedProcedureRefs: ["WPS-PP-01"],
    operations: [{ sequence: 1, operation: "cutting", workInstructionRef: "WI-CUT-01", status: "complete" }]
  });
  assert.equal(canCloseShopJob(job), false);
});
