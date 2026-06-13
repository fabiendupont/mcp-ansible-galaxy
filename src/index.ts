#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createSource, type Source } from "./galaxy/source.js";
import { ValidationError } from "./errors.js";
import { outputSpecs } from "./features.js";
import { log } from "./logger.js";
import { increment } from "./metrics.js";

export const VERSION = "0.2.0";

const FQCN_RE = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_.]*$/;

function validateFqcn(fqcn: string): void {
  if (!FQCN_RE.test(fqcn)) {
    throw new ValidationError(
      "fqcn",
      `'${fqcn}' is not a valid fully-qualified name. Expected format: namespace.collection.name (e.g., 'community.postgresql.postgresql_db')`,
    );
  }
}

function errorResponse(e: unknown) {
  const message = e instanceof Error ? e.message : String(e);
  log.error("tool error", { type: e instanceof Error ? e.constructor.name : "unknown", message });
  increment("mcp_errors_total");
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true as const,
  };
}

function letterGrade(score: number): string {
  if (score >= 0.9) return "A";
  if (score >= 0.7) return "B";
  if (score >= 0.5) return "C";
  if (score >= 0.3) return "D";
  return "F";
}

export function createServer(source: Source): McpServer {
  const server = new McpServer({
    name: "ansible-galaxy",
    version: VERSION,
  });

  server.registerTool("search_collections", {
    title: "Search Ansible Galaxy",
    description:
      "Search for Ansible collections by keyword. Returns collection names, " +
      "descriptions, and versions.",
    inputSchema: {
      query: z.string().describe("Search keywords"),
      limit: z.number().optional().describe("Max results (default: 10)"),
    },
  }, async ({ query, limit }) => {
    increment("mcp_requests_total");
    try {
      const results = await source.search(query, Math.min(limit || 10, 50));
      return {
        content: [{
          type: "text",
          text: JSON.stringify(results.map(c => ({
            fqcn: `${c.namespace}.${c.name}`,
            description: c.description,
            version: c.latest_version,
          })), null, 2),
        }],
      };
    } catch (e) {
      return errorResponse(e);
    }
  });

  server.registerTool("get_collection_modules", {
    title: "List collection modules",
    description: "List all modules in a collection with their descriptions.",
    inputSchema: {
      namespace: z.string().describe("Collection namespace"),
      name: z.string().describe("Collection name"),
    },
  }, async ({ namespace, name }) => {
    increment("mcp_requests_total");
    try {
      const modules = await source.listModules(namespace, name);
      return { content: [{ type: "text", text: JSON.stringify(modules, null, 2) }] };
    } catch (e) {
      return errorResponse(e);
    }
  });

  server.registerTool("get_collection_roles", {
    title: "List collection roles",
    description: "List all roles in a collection with their descriptions.",
    inputSchema: {
      namespace: z.string().describe("Collection namespace"),
      name: z.string().describe("Collection name"),
    },
  }, async ({ namespace, name }) => {
    increment("mcp_requests_total");
    try {
      const roles = await source.listRoles(namespace, name);
      return { content: [{ type: "text", text: JSON.stringify(roles, null, 2) }] };
    } catch (e) {
      return errorResponse(e);
    }
  });

  server.registerTool("get_module_spec", {
    title: "Get module input/output contract",
    description:
      "Get the full input/output contract for a module. Returns argument_spec " +
      "(inputs) and RETURN docstring (outputs) with a documentation quality grade.",
    inputSchema: {
      fqcn: z.string().describe("Fully qualified module name (e.g., 'community.postgresql.postgresql_db')"),
    },
  }, async ({ fqcn }) => {
    increment("mcp_requests_total");
    try {
      validateFqcn(fqcn);
      const spec = await source.getModuleSpec(fqcn);
      return { content: [{ type: "text", text: JSON.stringify(spec, null, 2) }] };
    } catch (e) {
      return errorResponse(e);
    }
  });

  server.registerTool("get_role_spec", {
    title: "Get role input/output contract",
    description:
      "Get the full input/output contract for a role. Returns argument_specs.yml " +
      "(inputs) and output_specs.yml (outputs) with a documentation quality grade. " +
      "Call this for EACH role before generating a playbook to discover the exact " +
      "fact names the role sets.",
    inputSchema: {
      fqcn: z.string().describe("Fully qualified role name (e.g., 'redhat.rhel_system_roles.firewall')"),
    },
  }, async ({ fqcn }) => {
    increment("mcp_requests_total");
    try {
      validateFqcn(fqcn);
      const spec = await source.getRoleSpec(fqcn);
      return { content: [{ type: "text", text: JSON.stringify(spec, null, 2) }] };
    } catch (e) {
      return errorResponse(e);
    }
  });

  server.registerTool("grade_collection", {
    title: "Grade collection documentation",
    description:
      "Grade a collection on documentation quality. Returns A-F grade based on " +
      "module RETURN documentation. With ANSIBLE_OUTPUT_SPECS=true, also checks " +
      "whether roles have output_specs.yml.",
    inputSchema: {
      namespace: z.string().describe("Collection namespace"),
      name: z.string().describe("Collection name"),
    },
  }, async ({ namespace, name }) => {
    increment("mcp_requests_total");
    try {
      const modules = await source.listModules(namespace, name);
      const roles = await source.listRoles(namespace, name);

      let modulesWithContains = 0;
      for (const mod of modules) {
        try {
          const spec = await source.getModuleSpec(mod.fqcn);
          if (spec.grade.has_contains) modulesWithContains++;
        } catch (e) {
          log.warn("skipping module during grading", { fqcn: mod.fqcn, error: String(e) });
        }
      }

      let rolesWithOutputSpecs = 0;
      if (outputSpecs) {
        for (const role of roles) {
          try {
            const spec = await source.getRoleSpec(role.fqcn);
            if (spec.grade.has_output_specs) rolesWithOutputSpecs++;
          } catch (e) {
            log.warn("skipping role during grading", { fqcn: role.fqcn, error: String(e) });
          }
        }
      }

      const modScore = modules.length > 0 ? modulesWithContains / modules.length : 1;
      const roleScore = outputSpecs && roles.length > 0
        ? rolesWithOutputSpecs / roles.length
        : 1;
      const overall = modules.length > 0 && outputSpecs && roles.length > 0
        ? modScore * 0.6 + roleScore * 0.4
        : modScore;

      const result: Record<string, unknown> = {
        fqcn: `${namespace}.${name}`,
        grade: letterGrade(overall),
        modules_total: modules.length,
        modules_with_return: modulesWithContains,
      };

      if (outputSpecs) {
        result.roles_total = roles.length;
        result.roles_with_output_specs = rolesWithOutputSpecs;
      }

      return {
        content: [{
          type: "text",
          text: JSON.stringify(result, null, 2),
        }],
      };
    } catch (e) {
      return errorResponse(e);
    }
  });

  return server;
}

async function main() {
  const source = createSource();
  const server = createServer(source);

  const transport = process.argv.includes("--http") || process.env.MCP_TRANSPORT === "http"
    ? "http"
    : "stdio";

  if (transport === "http") {
    const { startHttpServer } = await import("./http.js");
    await startHttpServer(server);
  } else {
    const stdioTransport = new StdioServerTransport();
    await server.connect(stdioTransport);
  }

  const sourceType = process.env.ANSIBLE_SOURCE_TYPE || "galaxy";
  const rolesPath = process.env.ANSIBLE_ROLES_PATH || "";
  log.info(`server started (transport: ${transport}, source: ${sourceType}${rolesPath ? `, path: ${rolesPath}` : ""})`);

  const shutdown = async () => {
    log.info("shutting down");
    await server.close();
    process.exit(0);
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  log.error("fatal error", { error: String(err) });
  process.exit(1);
});
