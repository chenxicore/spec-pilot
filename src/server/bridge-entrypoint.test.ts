// @vitest-environment node
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";

const entry = new URL("./index.ts", import.meta.url);
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

it("only starts the production bridge when its module is the process entry point", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "specpilot-bridge-entry-"));
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production", PORT: "0", SPECPILOT_STATE_FILE: join(cwd, "state.json"),
    SPECPILOT_AGENT_PROCESS_DIR: join(cwd, "agents"), SPECPILOT_PROTOTYPE_RUN_DIR: join(cwd, "prototypes") };
  delete env.VITEST;
  try {
    const imported = spawnSync(process.execPath, ["--import", tsx, "--input-type=module", "-e", `await import(${JSON.stringify(entry.href)})`], { cwd, env, timeout: 8000, encoding: "utf8" });
    expect(imported.status, imported.stderr).toBe(0);
    expect(readdirSync(cwd)).toEqual([]);
    const bridge = spawn(process.execPath, ["--import", tsx, fileURLToPath(entry)], { cwd, env });
    const closed = once(bridge, "close");
    try {
      const [output] = await Promise.race([
        once(bridge.stdout, "data", { signal: AbortSignal.timeout(8000) }),
        closed.then(([code]) => { throw new Error(`Bridge exited before listening (${code})`); })
      ]);
      const address = String(output).match(/SpecPilot Local Bridge: (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      expect(address).toBeTruthy();
      expect(await (await fetch(`${address}/api/health`, { signal: AbortSignal.timeout(2000) })).json()).toMatchObject({ ok: true });
    } finally {
      bridge.kill();
      await closed;
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 20000);
