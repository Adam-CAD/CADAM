# CADAM Engineering Platform — capability architecture

**Status:** executable foundation packages now exist for shared engineering data, IFC inspection, P&ID graph validation, thermoplastic bend allowance and shop-job control, plus local OpenSCAD MCP. These are bounded implementation slices—not full BIM authoring, Revit/Plant 3D native integrations, fabrication machine control or engineering-code certification.

## Product direction
Evolve CADAM from text-to-solid into an AI-orchestrated engineering workspace with a shared project model, discipline workbenches, revisioned deliverables, traceable checks, and workshop execution packs. AI providers plan and author; deterministic engineering services validate, calculate, translate, and export.

## Workbenches and deliverables

| Workbench | Authoring / data model | Interoperability targets | Core workflows |
|---|---|---|---|
| Mechanical product design | Parametric features, assemblies, GD&T, materials | STEP AP242, IGES, STL/3MF, DXF, PDF, FreeCAD | Part → assembly → drawings → release |
| BIM / building | IFC entities, levels, spaces, systems, property sets, classifications | IFC2x3/IFC4/IFC4.3, BCF, IDS, RVT via Revit add-in/API, DWG/DXF | Spatial model → coordination → IDS/clash → schedules → issue |
| Revit interoperability | Family/type mapping, shared parameters, categories, worksets, view/sheet mapping | IFC exchange plus optional Autodesk Revit add-in | Map → import/export → compare → resolve → publish |
| Plant engineering | Equipment, line list, P&ID graph, piping components, nozzles, supports, instruments, valves, specs, tags | Plant 3D/DWG via supported integration, PCF, DEXPI/ISO 15926 where supported, STEP/IFC for suitable geometry | Process basis → P&ID → line list → routing → review → isometrics → MTO |
| Electrical / instrumentation | Cable, tray, panels, I/O, loop and instrument index, load schedules | DWG/DXF, CSV/XLSX, IFC where applicable | Load list → single lines → cable schedule → loop packs → commissioning |
| Civil / structural | Grids, terrain, foundations, steel/concrete members, load cases | IFC, LandXML, DXF/DWG, STEP, analysis adapters | Survey → model → analysis handoff → coordination → drawings |
| Thermoplastic fabrication | Sheet/pipe/duct parts, grade, thickness, bend radii, weld joints, cut lists, nesting | STEP, DXF, SVG, PDF, CSV, CNC post-processors | Design → material selection → flat pattern → nesting → cut → form → join → inspect → test → dossier |
| Workshop / manufacturing | Routing, operations, work centres, tooling, labor, QC, travelers, serial/lot traceability | ERP/MRP APIs, CSV/XLSX, barcode/QR, CNC and inspection adapters | Estimate → traveler → manufacture → QC → pack/ship |
| Facilities / asset lifecycle | Equipment register, spaces, maintainable assets, inspection and maintenance data | IFC, COBie, CMMS/EAM | Handover → asset validation → maintenance plan → work order |

## Implemented software slices

- `packages/engineering-core`: Zod contracts for multi-discipline projects, assets, revisions, issues and workflows; dependency-cycle and release-gate checks.
- `packages/bim-ifc`: IFC STEP envelope/schema/entity inventory plus a `web-ifc` parser adapter. Parser acceptance is not a full IDS/MVD, geometry, clash or code-compliance validation.
- `packages/plant-engineering`: P&ID graph model for equipment/instruments/valves and line segments, with endpoint/tag validation and disconnected-node/design-basis warnings. It is not yet a full P&ID editor or hydraulic/piping design solver.
- `packages/fabrication-engineering`: bend allowance calculation using a supplied, procedure-backed K-factor and a controlled shop-job/traveler model. It does not infer process parameters or machine-ready NC output.
- `packages/cadam-mcp`: local OpenSCAD workspace/model/export tools.

## Shared project information model
Every project needs project/site metadata, units and coordinate reference system, discipline, stage, status and revision; stable GUIDs and typed relationships; requirements linked to model objects and verification evidence; materials with grade/standard/manufacturer/batch/certificate; change sets, reviews, approvals, audit trail and immutable released snapshots. AI-generated content is always marked DRAFT / UNVERIFIED until reviewed.

IFC is the BIM exchange backbone, not a universal replacement for native authoring. Revit-native RVT creation/editing requires a separately deployed Autodesk Revit add-in/API in a compatible Revit environment. Plant 3D native project manipulation likewise requires a supported Autodesk integration. Neutral exchanges must state fidelity limits; IFC is not native RVT and PCF is not a complete Plant 3D project.

## Engineering validation gates
1. Input: units, coordinate system, revision, design conditions, material grade, code jurisdiction and missing inputs.
2. Geometry: valid solids, watertightness where required, self-intersection, clearances, tolerances and manufacturability.
3. Discipline: BIM property/IDS checks; P&ID connectivity/tag checks; piping spec/nozzle/line checks; drawing/BOM reconciliation.
4. Analysis: named solver/version, assumptions, boundary conditions, mesh/convergence and independent review. Never invent simulation results.
5. Manufacturing: process capability, tool access, bend limits, qualified joint procedure, cut/nest validation and inspection plan.
6. Release: authorized human sign-off, revision lock, deliverable manifest, checksums and transmittal.

No AI-only release for safety-critical, pressure-retaining, structural, fire/life-safety or regulated design. Code compliance and pressure-test acceptance require competent engineers under applicable jurisdiction and qualified procedures.

## Thermoplastic fabrication workflow
1. Define service: fluid/gas, temperature, pressure/vacuum, chemical exposure, UV/weathering, fire requirements, design life, installation environment and jurisdiction.
2. Select a suitable thermoplastic family and grade from supplier data; record compatibility and design allowables. Never infer a grade from a generic polymer name.
3. Define process: sheet fabrication, extrusion, thermoforming, CNC routing, hot-gas welding, extrusion welding, socket/butt fusion or another qualified joining method.
4. Model parts and assemblies with thickness, bend radius, allowances, shrinkage/process notes and joint identification.
5. Generate flat patterns, DXF cut files, nesting, stock optimization and labelled cut lists. Verify dimensions and machine postprocessor before NC release.
6. Generate controlled shop traveler: operation sequence, work centre, operator, tooling, material batch, approved joining procedure reference, process record, hold points and sign-offs.
7. Record in-process checks: dimensions, fit-up, joint preparation, equipment calibration, operator qualification and visual inspection.
8. Perform required NDT/pressure/leak tests only to approved design code and qualified procedure; capture instrument calibration and results.
9. Compile as-built drawings, material certificates, batch traceability, inspection/test records, nonconformance dispositions and final dossier.

CADAM may generate templates and capture records; it must not autonomously prescribe universal welding temperatures, fusion times, pressures or acceptance limits. These depend on material grade, thickness, process, equipment, qualified procedure and governing standard.

## Recommended service architecture
- project-service: projects, revisions, roles, approvals and audit events.
- engineering-schema: typed discipline objects, units, classifications, GUIDs and validation rules.
- geometry-service: OpenSCAD for scriptable solids; FreeCAD/OpenCascade for B-rep, STEP/IGES and drawings.
- bim-service: IFC parsing/validation, IDS, BCF issue exchange, schedules and quantity takeoff.
- revit-bridge: separately installed Revit add-in; explicit mapping and round-trip diff reports.
- plant-service: P&ID graph, tag/line/equipment registers, PCF and isometric handoff; Plant 3D bridge as a separate adapter.
- fabrication-service: flat patterns, nesting, routing, travelers, material/lot traceability and inspection records.
- analysis-orchestrator: solver adapters with reproducible inputs/outputs.
- document-service: drawings, PDFs, transmittals, BOM/MTO and manufacturing dossiers.
- mcp-gateway: typed tools, auth, tenant isolation, quotas, audit and artifact access. Local stdio is for desktop development; remote clients require authenticated HTTPS.

## Delivery sequence
### Phase A — foundation (this branch)
Discipline capability registry, workflow templates, format/fidelity matrix, engineering release policy and sample thermoplastic traveler.
### Phase B — interoperable data and geometry
FreeCAD/OpenCascade worker; STEP/IGES; IFC/IDS/BCF pipeline; stable IDs, revisioning, artifact storage and audit.
### Phase C — plant and fabrication
P&ID graph, registers, PCF exchange, isometrics; supplier-backed thermoplastic material library, flat patterns, nesting, travelers and traceability.
### Phase D — native integrations and production
Revit add-in and Plant 3D adapter, ERP/MRP/CMMS connectors, role-based approvals, tenant-isolated HTTPS MCP, end-to-end tests and deployment.

## Definition of done
A capability is not supported merely because its file extension appears in a menu. It needs a documented schema, real import/export adapter, round-trip/fidelity tests, fixtures, validation report, error handling, user-visible limitations and CI coverage. Native-format claims require tests against the actual target application/version.
