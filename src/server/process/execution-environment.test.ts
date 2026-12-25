// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { isolatedProjectEnvironment, isolatedProviderEnvironment } from "./execution-environment";
import { executionSandboxModeFromEnvironment, executionSandboxStatus, sandboxedInvocation } from "./execution-sandbox";

describe("isolated project environment", () => {
  it("removes inherited credentials while keeping command essentials", () => {
    const env = isolatedProjectEnvironment({ PATH: "/bin", HOME: "/tmp/home", API_KEY: "secret", DATABASE_PASSWORD: "secret", PORT: "4000" });
    expect(env).toMatchObject({ PATH: "/bin", HOME: "/tmp/home", PORT: "4000", CI: "1", NO_COLOR: "1" });
    expect(env.API_KEY).toBeUndefined();
    expect(env.DATABASE_PASSWORD).toBeUndefined();
  });

  it("removes connection-string and database-password aliases", () => {
    const env = isolatedProjectEnvironment({ DATABASE_URL: "postgres://fixture:secret@localhost/db", PGPASSWORD: "secret", REDIS_URL: "redis://:secret@localhost", MONGO_URI: "mongodb://fixture:secret@localhost/db", PATH: "/bin" });
    expect(env).toMatchObject({ PATH: "/bin", CI: "1", NO_COLOR: "1" });
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.PGPASSWORD).toBeUndefined();
    expect(env.REDIS_URL).toBeUndefined();
    expect(env.MONGO_URI).toBeUndefined();
  });
});

it("keeps only provider runtime variables and allows explicit credentials", () => {
  const env = isolatedProviderEnvironment({ PATH: "/bin", HOME: "/tmp/home", API_KEY: "bridge-secret", NODE_ENV: "test", XDG_CONFIG_HOME: "/tmp/config", RANDOM_SECRET: "hidden" }, { PROVIDER_TOKEN: "explicit-token" });
  expect(env).toMatchObject({ PATH: "/bin", HOME: "/tmp/home", NODE_ENV: "test", XDG_CONFIG_HOME: "/tmp/config", PROVIDER_TOKEN: "explicit-token", CI: "1", NO_COLOR: "1" });
  expect(env.API_KEY).toBeUndefined();
  expect(env.RANDOM_SECRET).toBeUndefined();
});

it("reports the actual sandbox capability instead of claiming OS isolation", () => {
  const status = executionSandboxStatus("off");
  expect(status).toMatchObject({ mode: "off", kind: "disabled", available: false });
  expect(sandboxedInvocation("sh", ["-lc", "pwd"], process.cwd(), "off")).toMatchObject({ command: "sh", status });
});

it("exposes the configured mode so every execution path can honor required", () => {
  vi.stubEnv("SPECPILOT_EXECUTION_SANDBOX", "required");
  expect(executionSandboxModeFromEnvironment()).toBe("required");
  vi.stubEnv("SPECPILOT_EXECUTION_SANDBOX", "off");
  expect(executionSandboxModeFromEnvironment()).toBe("off");
});

it("fails explicitly when a required OS sandbox is unavailable", () => {
  if (executionSandboxStatus("required").available) return;
  expect(() => sandboxedInvocation("sh", ["-lc", "true"], process.cwd(), "required")).toThrow("没有可用 OS 沙箱");
});
