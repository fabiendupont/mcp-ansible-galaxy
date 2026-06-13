import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { FieldSpec } from "../types.js";

describe("parseDocstring", () => {
  it("extracts triple-double-quoted docstring", async () => {
    const { parseDocstring } = await import("../galaxy/parser.js");
    const source = `DOCUMENTATION = """\nmodule: test\nshort_description: A test\n"""`;
    expect(parseDocstring(source, "DOCUMENTATION")).toBe("\nmodule: test\nshort_description: A test\n");
  });

  it("extracts raw triple-quoted docstring", async () => {
    const { parseDocstring } = await import("../galaxy/parser.js");
    const source = `RETURN = r'''\nresult:\n  type: dict\n'''`;
    expect(parseDocstring(source, "RETURN")).toBe("\nresult:\n  type: dict\n");
  });

  it("returns null when docstring not found", async () => {
    const { parseDocstring } = await import("../galaxy/parser.js");
    expect(parseDocstring("# no docstring here", "DOCUMENTATION")).toBeNull();
  });

  it("extracts the correct named block", async () => {
    const { parseDocstring } = await import("../galaxy/parser.js");
    const source = `DOCUMENTATION = """\nmodule: test\n"""\nRETURN = """\nresult:\n  type: str\n"""`;
    expect(parseDocstring(source, "RETURN")).toBe("\nresult:\n  type: str\n");
  });
});

describe("gradeReturn (gate off)", () => {
  it("grades A when RETURN block has fields", async () => {
    const { gradeReturn } = await import("../galaxy/parser.js");
    const outputs: Record<string, FieldSpec> = {
      result: { type: "str", description: "test" },
    };
    expect(gradeReturn(outputs).score).toBe("A");
  });

  it("grades A even when dict lacks contains (gate off)", async () => {
    const { gradeReturn } = await import("../galaxy/parser.js");
    const outputs: Record<string, FieldSpec> = {
      result: { type: "dict", description: "test", required: true, sample: {} },
    };
    expect(gradeReturn(outputs).score).toBe("A");
  });

  it("grades F when no RETURN fields", async () => {
    const { gradeReturn } = await import("../galaxy/parser.js");
    expect(gradeReturn({}).score).toBe("F");
  });
});

describe("gradeReturn (gate on)", () => {
  beforeEach(() => {
    vi.stubEnv("ANSIBLE_OUTPUT_SPECS", "true");
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("grades A when all fields are complete", async () => {
    const { gradeReturn } = await import("../galaxy/parser.js");
    const outputs: Record<string, FieldSpec> = {
      result: { type: "str", description: "test", required: true, sample: "foo" },
    };
    const grade = gradeReturn(outputs);
    expect(grade.score).toBe("A");
    expect(grade.has_contains).toBe(true);
    expect(grade.has_sample).toBe(true);
    expect(grade.has_required).toBe(true);
  });

  it("grades F when dict field lacks contains", async () => {
    const { gradeReturn } = await import("../galaxy/parser.js");
    const outputs: Record<string, FieldSpec> = {
      result: { type: "dict", description: "test", required: true, sample: {} },
    };
    expect(gradeReturn(outputs).score).toBe("F");
  });

  it("grades B when missing sample but has required", async () => {
    const { gradeReturn } = await import("../galaxy/parser.js");
    const outputs: Record<string, FieldSpec> = {
      result: { type: "str", description: "test", required: true },
    };
    expect(gradeReturn(outputs).score).toBe("B");
  });

  it("grades C when missing both sample and required", async () => {
    const { gradeReturn } = await import("../galaxy/parser.js");
    const outputs: Record<string, FieldSpec> = {
      result: { type: "str", description: "test" },
    };
    expect(gradeReturn(outputs).score).toBe("C");
  });
});

describe("parseModuleSource", () => {
  it("parses a module with DOCUMENTATION and RETURN", async () => {
    const { parseModuleSource } = await import("../galaxy/parser.js");
    const source = `
DOCUMENTATION = """
module: my_module
short_description: Does things
options:
  name:
    type: str
    description: The name
    required: true
"""

RETURN = """
result:
  type: str
  description: The result
  returned: always
  sample: hello
"""
`;
    const spec = parseModuleSource(source, "ns.coll.my_module");
    expect(spec.fqcn).toBe("ns.coll.my_module");
    expect(spec.short_description).toBe("Does things");
    expect(spec.inputs).toHaveProperty("name");
    expect(spec.outputs).toHaveProperty("result");
    expect(spec.outputs.result.returned).toBe("always");
  });

  it("handles module with no RETURN block", async () => {
    const { parseModuleSource } = await import("../galaxy/parser.js");
    const source = `DOCUMENTATION = """\nmodule: test\nshort_description: Minimal\n"""`;
    const spec = parseModuleSource(source, "ns.coll.test");
    expect(spec.short_description).toBe("Minimal");
    expect(Object.keys(spec.outputs)).toHaveLength(0);
  });

  it("handles module with no docstrings", async () => {
    const { parseModuleSource } = await import("../galaxy/parser.js");
    const spec = parseModuleSource("# empty module", "ns.coll.empty");
    expect(spec.short_description).toBe("");
    expect(Object.keys(spec.inputs)).toHaveLength(0);
    expect(Object.keys(spec.outputs)).toHaveLength(0);
  });
});

describe("parseRoleMeta (gate off)", () => {
  it("parses argument_specs", async () => {
    const { parseRoleMeta } = await import("../galaxy/parser.js");
    const argSpecs = `
argument_specs:
  main:
    short_description: Main entry
    options:
      port:
        type: int
        description: Port number
`;
    const spec = parseRoleMeta(argSpecs, null, "ns.coll.role", "A role");
    expect(spec.inputs).toHaveProperty("port");
    expect(spec.grade.score).toBe("A");
  });

  it("grades B when no argument_specs (gate off, no penalty for missing output_specs)", async () => {
    const { parseRoleMeta } = await import("../galaxy/parser.js");
    const spec = parseRoleMeta(null, null, "ns.coll.role", "");
    expect(spec.grade.score).toBe("B");
    expect(spec.grade.has_argument_specs).toBe(false);
  });
});

describe("parseRoleMeta (gate on)", () => {
  beforeEach(() => {
    vi.stubEnv("ANSIBLE_OUTPUT_SPECS", "true");
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("parses argument_specs and output_specs", async () => {
    const { parseRoleMeta } = await import("../galaxy/parser.js");
    const argSpecs = `
argument_specs:
  main:
    short_description: Main entry
    options:
      port:
        type: int
        description: Port number
`;
    const outSpecs = `
output_specs:
  main:
    short_description: Main outputs
    outputs:
      service_port:
        type: int
        description: Configured port
`;
    const spec = parseRoleMeta(argSpecs, outSpecs, "ns.coll.role", "A role");
    expect(spec.fqcn).toBe("ns.coll.role");
    expect(spec.inputs).toHaveProperty("port");
    expect(spec.outputs).toHaveProperty("service_port");
    expect(spec.grade.score).toBe("A");
  });

  it("grades F when no output_specs", async () => {
    const { parseRoleMeta } = await import("../galaxy/parser.js");
    const spec = parseRoleMeta(null, null, "ns.coll.role", "");
    expect(spec.grade.score).toBe("F");
    expect(spec.grade.has_output_specs).toBe(false);
  });

  it("grades B when output_specs but no argument_specs", async () => {
    const { parseRoleMeta } = await import("../galaxy/parser.js");
    const outSpecs = `
output_specs:
  main:
    outputs:
      fact_name:
        type: str
        description: A fact
`;
    const spec = parseRoleMeta(null, outSpecs, "ns.coll.role", "");
    expect(spec.grade.score).toBe("B");
    expect(spec.grade.has_output_specs).toBe(true);
    expect(spec.grade.has_argument_specs).toBe(false);
  });
});
