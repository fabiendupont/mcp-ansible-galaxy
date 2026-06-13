import { describe, it, expect } from "vitest";
import { NotFoundError, GalaxyApiError, ParseError, ValidationError } from "../errors.js";

describe("NotFoundError", () => {
  it("formats message with entity and fqcn", () => {
    const err = new NotFoundError("module", "ns.coll.mod");
    expect(err.message).toBe("module 'ns.coll.mod' not found");
    expect(err.name).toBe("NotFoundError");
    expect(err.entity).toBe("module");
    expect(err.fqcn).toBe("ns.coll.mod");
  });

  it("includes searched sources when provided", () => {
    const err = new NotFoundError("role", "ns.coll.role", ["LocalSource", "GalaxySource"]);
    expect(err.message).toContain("searched: LocalSource, GalaxySource");
  });
});

describe("GalaxyApiError", () => {
  it("formats message with URL and status", () => {
    const err = new GalaxyApiError("https://galaxy.ansible.com/api/test", 404, "Not Found");
    expect(err.message).toBe("Galaxy API 404 Not Found for https://galaxy.ansible.com/api/test");
    expect(err.status).toBe(404);
  });
});

describe("ParseError", () => {
  it("formats message with source and detail", () => {
    const err = new ParseError("tarball", "invalid gzip");
    expect(err.message).toBe("Failed to parse tarball: invalid gzip");
  });
});

describe("ValidationError", () => {
  it("formats message with field and detail", () => {
    const err = new ValidationError("fqcn", "bad format");
    expect(err.message).toBe("Invalid fqcn: bad format");
    expect(err.field).toBe("fqcn");
  });
});
