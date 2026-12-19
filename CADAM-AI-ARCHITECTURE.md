# CADAM AI — implementation notes

This branch adds an isolated AI-control layer alongside the existing CADAM application. The upstream application and its existing AI integration are intentionally left unchanged.

## Current architecture

- **CADAM web application:** existing React/TanStack/Three.js/OpenSCAD-WASM application.
- **CADAM MCP server:** `packages/cadam-mcp`; exposes CAD file operations as MCP tools over stdio.
- **Geometry engine:** OpenSCAD CLI for local model export. The browser app's OpenSCAD WASM remains the in-browser preview path.
- **Model workspace:** local directory selected with `CADAM_WORKSPACE`.

## Initial MCP tool surface

| Tool | Purpose |
| --- | --- |
| `cad_list_models` | List workspace models |
| `cad_create_model` | Create a parametric .scad model |
| `cad_read_model` | Read source |
| `cad_update_model` | Replace source |
| `cad_set_parameter` | Change a numeric top-level parameter |
| `cad_export` | Export supported OpenSCAD formats |
| `cad_open_workspace` | Report workspace and engine configuration |

## AI provider strategy

The MCP layer deliberately has no dependency on Anthropic, OpenAI, Google, or OpenRouter. The connected AI client supplies the reasoning and generates OpenSCAD source through the CAD tools. This separates CAD execution from model-provider choice. Existing provider integrations in the web app are not removed yet; that is a separate migration requiring review of all generation routes, image-input flows, streaming, structured outputs, and environment-variable usage.

## ChatGPT connectivity

The current implementation is an MCP stdio server, suitable for a compatible desktop client that can launch a local process. It is not, by itself, reachable from Android or a hosted ChatGPT client. Those clients require a publicly reachable HTTPS MCP endpoint with authentication, TLS, request limits, and per-user workspace isolation. Do not expose the local stdio server directly to the internet.

## Known gaps before production

1. Install dependencies and run TypeScript build/tests in a real Node environment.
2. Add integration tests with a temporary workspace and OpenSCAD.
3. Add preview artifact retrieval and secure download handling.
4. Add an authenticated remote MCP transport/deployment.
5. Add CADAM user/session authorization and workspace mapping.
6. Add OpenCascade/FreeCAD geometry backend for STEP/IGES; OpenSCAD does not provide those formats.
7. Migrate the web UI's model-generation service to a provider-neutral adapter and remove obsolete provider dependencies only after route-level tests pass.
8. Add CI, security review, rate limits, audit logs, and deployment configuration.

## Local setup

See [packages/cadam-mcp/README.md](packages/cadam-mcp/README.md).
