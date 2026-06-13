import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createSource, GalaxySource, LocalSource, ChainSource } from "../galaxy/source.js";

describe("createSource", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("defaults to GalaxySource", () => {
    delete process.env.ANSIBLE_SOURCE_TYPE;
    const src = createSource();
    expect(src).toBeInstanceOf(GalaxySource);
  });

  it("creates LocalSource when type=local", () => {
    const src = createSource({ type: "local", path: "/tmp/roles" });
    expect(src).toBeInstanceOf(LocalSource);
  });

  it("creates ChainSource when type=chain", () => {
    const src = createSource({ type: "chain", path: "/tmp/roles" });
    expect(src).toBeInstanceOf(ChainSource);
  });

  it("reads ANSIBLE_SOURCE_TYPE from env", () => {
    process.env.ANSIBLE_SOURCE_TYPE = "local";
    process.env.ANSIBLE_ROLES_PATH = "/tmp/test";
    const src = createSource();
    expect(src).toBeInstanceOf(LocalSource);
  });

  it("creates GalaxySource with custom URL", () => {
    const src = createSource({ galaxy_url: "https://hub.example.com" });
    expect(src).toBeInstanceOf(GalaxySource);
  });
});
