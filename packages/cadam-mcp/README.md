# CADAM MCP Server

A local Model Context Protocol (MCP) server that exposes CADAM/OpenSCAD model operations to compatible AI clients.

## Requirements

- Node.js 20.19+ (or 22.12+)
- OpenSCAD CLI installed and available on PATH
- npm 10+

## Install and run

```bash
cd packages/cadam-mcp
npm install
npm run build
CADAM_WORKSPACE=../../cadam-workspace node dist/index.js
```

The server uses MCP stdio transport. Configure your MCP-capable desktop client to launch this command as a local server. The exact configuration format depends on the client.

## Tools

- `cad_list_models` — list saved .scad files
- `cad_create_model` — create a model from complete OpenSCAD source
- `cad_read_model` — read source
- `cad_update_model` — replace source
- `cad_set_parameter` — safely change an existing numeric top-level parameter
- `cad_export` — export STL, OFF, AMF, 3MF, CSG, DXF, SVG, or PNG through OpenSCAD
- `cad_open_workspace` — report workspace configuration

## Safety and scope

Model names are restricted to safe filename characters; writes are confined to the configured workspace. OpenSCAD is invoked without a shell. The MCP server does not execute arbitrary shell commands.

This is the first integration layer, not yet a remote service. Android and hosted ChatGPT clients require a reachable authenticated HTTPS MCP endpoint; stdio alone is local-process transport. Do not expose an unauthenticated remote CAD execution endpoint.

## Roadmap

1. Connect model storage to the existing CADAM project/session model.
2. Add authenticated remote MCP transport for clients that support it.
3. Add model preview and artifact download resources.
4. Add geometry-kernel integration for STEP/IGES (OpenCascade/FreeCAD); these are not provided by OpenSCAD.
5. Add integration tests and CI on supported Node versions.
