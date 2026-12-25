import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PrototypeArtifact, PrototypeScreenshot } from "../domain/project/types";
import { capturePrototypeStateScreenshots } from "./prototypeGenerationCheck";
import { isolatedPrototypeContext, withPrototypeBrowser } from "./prototype-browser-session";

export type CapturedPrototypeScreenshot = PrototypeScreenshot & { path: string };
export type RenderedSurfaceColors = { body: string; main: string; viewport: "desktop" | "mobile" };

/** Entry images, post-action images and color sampling share one HTTP snapshot. */
export async function capturePrototypeVisuals(artifact: Pick<PrototypeArtifact, "files" | "entryPath" | "brief" | "interactions">, workspace: string, options: { signal?: AbortSignal; timeoutMs?: number } = {}) {
  return withPrototypeBrowser(artifact, options, async session => {
    const directory = join(workspace, "visual-review");
    mkdirSync(directory, { recursive: true });
    const screenshots: CapturedPrototypeScreenshot[] = [];
    let colors: RenderedSurfaceColors | undefined;
    for (const target of [{ viewport: "desktop" as const, width: 1440, height: 900 }, { viewport: "mobile" as const, width: 390, height: 844 }]) {
      const issues: string[] = [];
      const context = await isolatedPrototypeContext(session, target, issues);
      try {
        const page = await context.newPage();
        await page.goto(`${session.origin}/${artifact.entryPath}`, { waitUntil: "load", timeout: Math.min(15_000, session.remaining()) });
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await page.waitForTimeout(Math.min(350, session.remaining()));
        if (target.viewport === "desktop") colors = await page.evaluate(() => {
          const opaque = (element: Element | null) => {
            const color = element ? getComputedStyle(element).backgroundColor : "transparent";
            return color === "rgba(0, 0, 0, 0)" ? "transparent" : color;
          };
          const body = opaque(document.body);
          const main = opaque(document.querySelector("main, [role='main'], .app-shell, .page-shell"));
          return { body: body === "transparent" ? getComputedStyle(document.documentElement).backgroundColor : body, main: main === "transparent" ? body : main, viewport: "desktop" as const };
        });
        const data = await page.screenshot({ fullPage: true, timeout: Math.min(10_000, session.remaining()) });
        session.remaining();
        if (issues.length) throw new Error(issues[0]);
        const path = join(directory, `${target.viewport}.png`);
        writeFileSync(path, data);
        screenshots.push({ ...target, mimeType: "image/png", dataUrl: `data:image/png;base64,${data.toString("base64")}`, path });
      } finally { await context.close().catch(() => {}); }
    }
    const states = await capturePrototypeStateScreenshots(artifact, { signal: session.signal, session, timeoutMs: session.remaining(), outputDirectory: join(directory, "states") });
    session.remaining();
    return { screenshots, stateScreenshots: states.screenshots, stateEvidence: states.evidence, colors };
  });
}
