import test from "node:test";
import assert from "node:assert/strict";
import { canReleaseAsset, projectSchema, workflowSchema, validateWorkflowDependencies } from "../src/index.js";

const now = "2026-12-19T10:00:00.000Z";
const project = {
  id: "00000000-0000-4000-8000-000000000001",
  code: "PLANT-001",
  name: "Process facility",
  disciplines: ["plant", "piping", "instrumentation"],
  createdAt: now,
  updatedAt: now
};

test("project schema accepts a multi-discipline project", () => {
  assert.equal(projectSchema.parse(project).units, "mm");
});

test("project schema rejects duplicate disciplines", () => {
  assert.equal(projectSchema.safeParse({ ...project, disciplines: ["plant", "plant"] }).success, false);
});

test("workflow rejects unknown dependencies", () => {
  const result = workflowSchema.safeParse({
    id: "00000000-0000-4000-8000-000000000002",
    projectId: project.id,
    type: "thermoplastic_fabrication",
    title: "Fabricate sheet part",
    steps: [{ id: "cut", title: "Cut blank", dependsOn: ["missing"] }],
    createdAt: now,
    updatedAt: now
  });
  assert.equal(result.success, false);
});

test("workflow dependency validator detects cycles", () => {
  const parsed = workflowSchema.parse({
    id: "00000000-0000-4000-8000-000000000002",
    projectId: project.id,
    type: "workshop_job",
    title: "Job",
    steps: [
      { id: "a", title: "A", dependsOn: ["b"] },
      { id: "b", title: "B", dependsOn: ["a"] }
    ],
    createdAt: now,
    updatedAt: now
  });
  assert.equal(validateWorkflowDependencies(parsed).valid, false);
});

test("asset release requires approval and zero open critical issues", () => {
  const base = {
    id: "00000000-0000-4000-8000-000000000003",
    projectId: project.id,
    discipline: "mechanical",
    kind: "component",
    name: "Bracket",
    lifecycle: "approved",
    createdAt: now,
    updatedAt: now
  };
  assert.equal(canReleaseAsset({ ...base, sourceFormat: "manual", revision: "A", externalIds: {}, properties: {}, description: "" }, 0), true);
  assert.equal(canReleaseAsset({ ...base, sourceFormat: "manual", revision: "A", externalIds: {}, properties: {}, description: "" }, 1), false);
});
