// @vitest-environment node
import { expect, it } from "vitest";
import { workspaceArtifactPaths } from "./workspace-artifact-dependencies";

it("follows local HTML, CSS, modules, srcset and literal asset URLs with cycles and excludes unrelated assets", () => {
  const files: Record<string, string> = {
    "pages/index.html": `<link href='../style.css?v=1'><img srcset="../a.png 1x, ../b.png 2x"><script type="module" src="../main.js"></script><a href="other.html#x">next</a>`,
    "style.css": `@import './theme.css'; body{background:url('a.png')}`,
    "theme.css": `@import './style.css'; @font-face{src:url(font.woff2)}`,
    "main.js": `import './util.js'; export {x} from './util.js'; import('./lazy.js'); const a=new URL('./a.png',import.meta.url); fetch('./data.json');`,
    "util.js": `import './main.js'; // import './not-a-dependency.js'\nconst message = "import './also-not-a-dependency.js'";`, "lazy.js": "", "pages/data.json": "{}", "a.png": "PNG", "b.png": "PNG", "font.woff2": "font",
    "pages/other.html": `<a href="index.html">back</a><img src="https://example.com/external.png">`
  };
  for (let i=0;i<210;i++) files[`unused-${i}.js`] = "unrelated";
  const paths = workspaceArtifactPaths(["pages/index.html"], path => path in files ? Buffer.from(files[path]) : undefined);
  expect(paths.sort()).toEqual(Object.keys(files).filter(path => !path.startsWith("unused")).sort());
});
it("rejects missing dependencies, traversal and budgets instead of silently truncating", () => {
  for (const src of ["missing.png", "%2e%2e/outside.png", "../outside.png"]) {
    expect(() => workspaceArtifactPaths(["index.html"], path => path === "index.html" ? Buffer.from(`<img src="${src}">`) : undefined)).toThrow();
  }
  expect(() => workspaceArtifactPaths(["../index.html"], () => Buffer.from(""))).toThrow();
  expect(() => workspaceArtifactPaths(["index.html"], path => Buffer.from(path === "index.html" ? Array.from({length:200},(_,i)=>`<img src="${i}.png">`).join("") : "a"))).toThrow("预算");
});
