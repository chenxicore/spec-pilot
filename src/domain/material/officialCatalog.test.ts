import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { defaultOfficialDesignSystem, defaultOfficialDesignSystemIdForKind, defaultOfficialDesignSystemResource, getOfficialMaterial, officialMaterials } from "./officialCatalog";

describe("official catalog design systems", () => {
  it("uses per-template static thumbnails without adding them to deliverable files", () => {
    const templates = officialMaterials.filter((material) => material.category === "page-kit");
    const manifest = JSON.parse(readFileSync(resolve("public/official-resources/template-thumbnails.json"), "utf8")) as { entries: Record<string, { release: string; previewPath: string; thumbnailPath: string; thumbnailSha256: string; sourceFiles: Array<{ path: string; sha256: string }> }> };
    expect(templates).toHaveLength(18);
    expect(Object.keys(manifest.entries)).toHaveLength(18);
    for (const template of templates) {
      expect(template.templateProfile?.useCase, `${template.id} should explain its use case`).toBeTruthy();
      expect(["website", "saas", "data", "collaboration", "commerce", "mobile", "ai"]).toContain(template.templateProfile?.category);
      expect(template.templateProfile?.interactionFocus.length, `${template.id} should name interactions`).toBeGreaterThan(0);
      expect(typeof template.templateProfile?.mobileSupport).toBe("boolean");
      expect(template.thumbnailPath, `${template.id} should have a card thumbnail`).toBeDefined();
      expect(template.files.some((file) => file.path === template.thumbnailPath)).toBe(false);
      const thumbnail = readFileSync(resolve("public/official-resources", template.thumbnailPath!));
      expect(thumbnail.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      expect(thumbnail.byteLength).toBeGreaterThan(1000);
      const entry = manifest.entries[template.id];
      expect(entry, `${template.id} should have thumbnail provenance`).toBeDefined();
      expect(entry.release).toBe(template.release);
      expect(entry.previewPath).toBe(template.previewPath);
      expect(entry.thumbnailPath).toBe(template.thumbnailPath);
      expect(entry.thumbnailSha256).toBe(createHash("sha256").update(thumbnail).digest("hex"));
      expect(entry.sourceFiles).toEqual(template.files.map((file) => ({ path: file.path, sha256: createHash("sha256").update(file.content).digest("hex") })).sort((a, b) => a.path.localeCompare(b.path)));
    }
  });

  it("includes every local stylesheet and script referenced by official page templates", () => {
    for (const listing of officialMaterials.filter((material) => material.category === "page-kit")) {
      const material = getOfficialMaterial(listing.id)!;
      const paths = new Set(material.files.map((file) => file.path));
      const htmlFiles = material.files.filter((file) => file.mimeType === "text/html");

      for (const htmlFile of htmlFiles) {
        const tags = htmlFile.content.match(/<(?:link|script)\b[^>]*>/gi) || [];
        for (const tag of tags) {
          const isScript = /^<script\b/i.test(tag);
          const relation = tag.match(/\brel=["']([^"']+)["']/i)?.[1].toLowerCase();
          if (!isScript && relation !== "stylesheet") continue;
          const reference = tag.match(new RegExp(`\\b${isScript ? "src" : "href"}=["']([^"']+)["']`, "i"))?.[1];
          if (!reference || /^(?:[a-z]+:|\/|#)/i.test(reference)) continue;
          expect(paths, `${listing.id} should expose ${reference} referenced by ${htmlFile.path}`).toContain(reference.split(/[?#]/, 1)[0]);
        }
      }
    }

    const dashboard = getOfficialMaterial("official_template_saas_dashboard")!;
    expect(dashboard.files.map((file) => file.path)).toEqual(expect.arrayContaining(["shell.css", "app.js"]));
  });

  it("keeps the first official workbench templates visually distinct", () => {
    const expectedMarkers = {
      official_template_okr_operations: "#635bff",
      official_template_analytics_bi: "#0f766e",
      official_template_kanban_project: "#c56a12",
      official_template_triage_workbench: "#d11a52",
      official_template_admin_console: "#0f8a72",
      official_template_auth_portal: "#2f6fed"
    } as const;

    const styleContents = Object.entries(expectedMarkers).map(([id, marker]) => {
      const material = getOfficialMaterial(id)!;
      const stylesheet = material.files.find((file) => file.path === "styles.css");
      expect(stylesheet, `${id} should expose its visual variant stylesheet`).toBeDefined();
      expect(stylesheet!.content, `${id} should retain its own visual marker`).toContain(marker);
      return stylesheet!.content;
    });

    expect(new Set(styleContents).size).toBe(Object.keys(expectedMarkers).length);
  });

  it("resolves the matching default design system for each project kind", () => {
    expect(defaultOfficialDesignSystemIdForKind("website")).toBe("official_design_warm_editorial");
    expect(defaultOfficialDesignSystemIdForKind("game")).toBe("official_design_creative");
    expect(defaultOfficialDesignSystemIdForKind("mobile-app")).toBe("official_design_bento");
    expect(defaultOfficialDesignSystemIdForKind("mobile")).toBe("official_design_bento");
    expect(defaultOfficialDesignSystemIdForKind("saas")).toBe("official_design_clean");
    expect(defaultOfficialDesignSystemIdForKind("web-app")).toBe("official_design_clean");
    expect(defaultOfficialDesignSystemIdForKind("existing-project")).toBe("official_design_clean");
    expect(defaultOfficialDesignSystemIdForKind(undefined)).toBe("official_design_clean");
  });

  it("loads the default design system with complete files", () => {
    const saasSystem = defaultOfficialDesignSystem("saas");
    expect(saasSystem).toBeDefined();
    expect(saasSystem?.id).toBe("official_design_clean");
    expect(saasSystem?.category).toBe("theme-kit");
    const filePaths = saasSystem?.files.map((file) => file.path).sort();
    expect(filePaths).toEqual(["DESIGN.md", "components.html", "tokens.css"]);

    const resource = defaultOfficialDesignSystemResource("saas");
    expect(resource).toBeDefined();
    expect(resource?.source).toBe("official");
    expect(resource?.kind).toBe("design-system");
    expect(resource?.files).toHaveLength(3);
    const tokens = resource?.files.find((file) => file.role === "tokens");
    expect(tokens?.content).toContain("--accent");
    expect(tokens?.content).toContain("--border");
  });
});
