# Workflow templates

These are structured starter workflows, not substitutes for project-specific design codes or approved procedures. Each workflow produces a revisioned package and records the responsible reviewer.

## 1. BIM coordination and Revit exchange
1. Project setup: units, survey datum, CRS, levels, grids, classification and naming.
2. Author discipline objects with stable GUIDs and required properties.
3. Export IFC with mapping report and source application/version.
4. Validate schema and IDS; check geometry, duplicate GUIDs and spatial containment.
5. Coordinate clashes/clearances; create BCF issues with viewpoint and assigned owner.
6. Resolve issues, compare revisions and document accepted deviations.
7. Publish schedules, quantities, sheets, IFC, BCF, validation report and transmittal.
8. Optional Revit add-in maps categories/families/parameters; report round-trip differences before a human-approved save.

Outputs: IFC, BCF, IDS validation report, schedules, revision comparison and transmittal. Do not promise lossless conversion between IFC and RVT.

## 2. Plant P&ID to piping deliverables
1. Process basis: fluid/service, design pressure/temperature, operating envelope, code and line class.
2. Equipment register: tags, duties, nozzles, datasheets and design conditions.
3. P&ID graph: equipment, line segments, valves, instruments, reducers, spec breaks and connectivity.
4. Checks: tag uniqueness, open ends, flow/connectivity, line-number consistency and instrument references.
5. Line list: size, spec, service, design/operating conditions, insulation/tracing and test pack references.
6. 3D routing: equipment/nozzle interfaces, pipe specs, supports, access and maintainability.
7. Review: clash, stress-analysis handoff, support review and constructability.
8. Deliver PCF/neutral exchange, isometric review PDFs, MTO, line list, P&ID and issue register.

Hold points: process engineering approves design basis/P&ID; piping/materials approve specs; qualified specialists approve stress and support calculations. PCF is an exchange representation, not a complete native Plant 3D project.

## 3. Thermoplastic sheet/pipe fabrication
1. Design input: service conditions, grade, supplier data, thickness, code and joining method.
2. Material approval: chemical compatibility, design allowables, certificates and batch/lot traceability.
3. CAD: part geometry, bend radii, allowances, joint IDs, thickness and tolerances.
4. DFM: tool access, minimum features, flat pattern, nesting, stock and process capability.
5. Pre-release: dimension/geometry check, machine/postprocessor simulation and independent drawing review.
6. Shop traveler: operation sequence, operator qualification, tooling, equipment calibration and approved joining procedure reference.
7. Fabricate: issue material, cut, form, prepare joints and join using qualified procedure.
8. Inspect: in-process dimensions, fit-up, joint inspection, nonconformance and rework disposition.
9. Test: approved test procedure, calibrated instruments, recorded readings and authorized witness.
10. Dossier: as-built drawings, material certs, batch traceability, procedure records, QC/test results.

Never auto-fill process setpoints or acceptance criteria from generic polymer labels. Use approved supplier data, qualified procedure, applicable code and competent engineering review.

## 4. Workshop job traveler
Capture job/order ID, part/assembly revision, quantity, due date and priority; material grade, supplier, batch/lot, certificate and issued quantity; operation number, work centre, setup/tooling, controlled instruction and estimated/actual time; operator and qualification reference; equipment ID and calibration status; inspection characteristic, nominal/tolerance, method, actual result, inspector and timestamp; hold/witness points, NCR/deviation, rework route and disposition; final release signature, packaging, preservation and dispatch reference.

## 5. Engineering change and revision control
Change request → impact analysis across objects/drawings/BOM/procurement/shop orders → branch revision → update model/documents → rerun automated checks → discipline review → approve/reject → freeze released snapshot → issue transmittal → obsolete/supersede controlled copies.
