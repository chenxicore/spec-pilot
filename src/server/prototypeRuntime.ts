import { PROTOTYPE_TEXT_HELPERS } from "./prototypeText";
import { PROTOTYPE_INTERACTION_ACTIONS, type PrototypeInteraction } from "../domain/project/types";

const storageBridge = String.raw`<script data-specpilot-storage>
(() => {
  for (const name of ["localStorage", "sessionStorage"]) {
  try {
    void window[name];
    continue;
  } catch {
    const values = new Map();
    const storage = {
      getItem: (key) => values.has(String(key)) ? values.get(String(key)) : null,
      setItem: (key, value) => values.set(String(key), String(value)),
      removeItem: (key) => values.delete(String(key)),
      clear: () => values.clear(),
      key: (index) => Array.from(values.keys())[index] ?? null,
      get length() { return values.size; },
    };
    Object.defineProperty(window, name, { configurable: true, value: storage });
  }
  }
})();
</script>`;

const runtimeBridge = String.raw`<script data-specpilot-runtime>
(() => {
${PROTOTYPE_TEXT_HELPERS}
  const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const send = (payload) => parent.postMessage({ source: "specpilot-runtime", ...payload }, "*");
  const normalizeSelector = (selector) => {
    try {
      document.querySelector(selector);
      return selector;
    } catch {
      return selector.replace(/\[([a-zA-Z0-9_\-]+)=([^'"\]\s]*[./:][^'"\]\s]*)\]/g, '[$1="$2"]');
    }
  };
  const element = (selector) => {
    const target = document.querySelector(normalizeSelector(selector));
    if (!target) throw new Error("未找到元素：" + selector);
    return target;
  };
  const visible = (target) => {
    if (!target.getClientRects().length) return false;
    for (let node = target; node instanceof Element; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (node.hidden || style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || style.opacity === "0") return false;
    }
    return true;
  };
  const waitFor = async (check) => {
    const deadline = Date.now() + 3000;
    while (true) {
      try { return check(); } catch (error) {
        if (Date.now() >= deadline) throw error;
        await pause(50);
      }
    }
  };
  const perform = async (step) => {
    if (!${JSON.stringify(PROTOTYPE_INTERACTION_ACTIONS)}.includes(step.action)) throw new Error("未知 action：" + step.action);
    if (step.action === "assert") {
      if (!step.expected || step.value !== undefined) throw new Error("assert 必须提供 expected 且只读取状态");
      return;
    }
    if (step.action === "click" && step.value !== undefined) throw new Error("click 不接受 value，请使用 input");
    const target = await waitFor(() => {
      const target = element(step.selector);
      if (!visible(target) || target.closest('[inert], [aria-hidden="true"]')) throw new Error("操作入口不可见：" + step.selector);
      if (target.matches(":disabled") || target.getAttribute("aria-disabled") === "true") throw new Error("操作入口已禁用：" + step.selector);
      target.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const rect = target.getBoundingClientRect();
      const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
      const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
      if (left >= right || top >= bottom) throw new Error("操作入口位于视口外：" + step.selector);
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
      if (!hit || !target.contains(hit)) throw new Error("操作入口被遮挡：" + step.selector);
      return target;
    });
    const tagName = target.tagName.toLowerCase();
    if (step.action === "click") {
      if (tagName === "a" && target.getAttribute("href") && !target.getAttribute("href").startsWith("#")) {
        const preventNav = (e) => e.preventDefault();
        target.addEventListener("click", preventNav, { once: true });
      }
      target.click();
    }
    if (step.action === "input") {
      target.focus();
      target.value = step.value || "";
      target.dispatchEvent(new Event("input", { bubbles: true }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
    }
    if (step.action === "select") {
      target.value = step.value || "";
      target.dispatchEvent(new Event("change", { bubbles: true }));
    }
    await pause(80);
  };
  const verify = (expected) => {
    const target = element(expected.selector);
    if (expected.attribute && target.getAttribute(expected.attribute.name) !== expected.attribute.value) throw new Error("结果属性不等于：" + expected.attribute.name + "=" + expected.attribute.value);
    if (expected.hidden === true) {
      if (visible(target)) throw new Error("结果仍然显示：" + expected.selector);
    }
    if (expected.hidden !== true && !visible(target)) throw new Error("结果尚未显示：" + expected.selector);
    if (expected.text !== undefined && !prototypeTextMatches(target, expected.text, expected.hidden === true)) throw new Error("结果文字不包含：" + expected.text);
    if (expected.value !== undefined && target.value !== expected.value) throw new Error("结果值不等于：" + expected.value);
  };
  const viewport = () => innerWidth <= 600 ? "mobile" : innerWidth <= 900 ? "tablet" : "desktop";
  const failureDiagnostic = (selector, step) => {
    const sensitive = /password|passwd|secret|token|credential|authorization|api[-_]?key/i;
    const summarize = (node) => {
      const privateNode = node.matches('input[type="password"],input[type="hidden"]') || sensitive.test((node.getAttribute("name") || "") + " " + node.id);
      const attributes = {};
      for (const attr of Array.from(node.attributes)) {
        if (Object.keys(attributes).length >= 4) break;
        if (!/^(?:role|aria-label|data-[\w-]+)$/.test(attr.name) || sensitive.test(attr.name)) continue;
        attributes[attr.name] = privateNode ? "[redacted]" : attr.value.slice(0, 100);
      }
      return { tag: node.tagName.toLowerCase(), ...(node.id ? { id: node.id.slice(0, 100) } : {}), text: privateNode ? "[redacted]" : (visible(node) ? renderedPrototypeText(node) : normalizePrototypeText(node.textContent || "")).slice(0, 160), visible: visible(node) && !node.closest('[inert], [aria-hidden="true"]'), attributes };
    };
    let matches = [];
    try { matches = Array.from(document.querySelectorAll(normalizeSelector(selector))); } catch {}
    // Strip values from attribute selectors to show actual rendered record keys,
    // not a guessed ID or the contents of unrelated scripts/forms.
    const attributeNames = Array.from(selector.matchAll(/\[([\w-]+)/g), match => match[1]).slice(0, 3);
    const related = attributeNames.length ? Array.from(document.querySelectorAll(attributeNames.map(name => "[" + name + "]").join(","))).filter(node => visible(node)).slice(0, 4).map(summarize) : [];
    const controls = Array.from(document.querySelectorAll('button, [role="button"], [role="status"], [data-prototype-state], [data-testid]')).filter(node => visible(node) && !node.closest('[inert], [aria-hidden="true"]')).slice(0, 4).map(summarize);
    let obstructing;
    const target = matches[0];
    if (target && typeof document.elementFromPoint === "function") {
      try {
        const rect = target.getBoundingClientRect();
        const left = Math.max(0, Math.min(innerWidth - 1, (rect.left + rect.right) / 2));
        const top = Math.max(0, Math.min(innerHeight - 1, (rect.top + rect.bottom) / 2));
        const hit = document.elementFromPoint(left, top);
        if (hit && hit !== target && !target.contains(hit)) obstructing = summarize(hit);
      } catch {}
    }
    return { ...(step !== undefined ? { step } : {}), selector: selector.slice(0, 300), matches: matches.length, ...(target ? { target: summarize(target) } : {}), ...(obstructing ? { obstructing } : {}), related, visibleControls: controls };
  };
  const run = async (interaction) => {
    let phase = "action";
    let stepIndex;
    let selector = interaction.expected.selector;
    try {
      for (const [index, step] of interaction.steps.entries()) {
        stepIndex = index + 1;
        selector = step.selector;
        phase = step.action === "assert" ? "assertion" : "action";
        await perform(step);
        if (step.expected) {
          selector = step.expected.selector;
          phase = "assertion";
          await waitFor(() => verify(step.expected));
        }
      }
      stepIndex = undefined;
      selector = interaction.expected.selector;
      phase = "assertion";
      await waitFor(() => verify(interaction.expected));
      return { interactionId: interaction.id, status: "passed", message: "交互和结果断言通过", viewport: viewport(), phase: "complete", resetState: "fresh-page" };
    } catch (error) {
      let diagnostic;
      try { diagnostic = failureDiagnostic(selector, stepIndex); } catch {}
      return { interactionId: interaction.id, status: "failed", message: error instanceof Error ? error.message : "交互执行失败", viewport: viewport(), phase, resetState: "fresh-page", classification: "page", ...(diagnostic ? { diagnostic } : {}) };
    }
  };
  const runnerFailure = (interaction, message, phase = "reset") => ({ interactionId: interaction.id, status: "failed", message, viewport: viewport(), phase, resetState: phase === "reset" ? "failed" : "fresh-page", classification: "runner" });
  // A new opaque-origin frame resets DOM, JS closures, timers and browser storage together.
  const isolatedRun = (interaction, remaining, size) => new Promise((resolve) => {
    const frame = document.createElement("iframe");
    frame.title = "SpecPilot interaction check";
    frame.setAttribute("sandbox", "allow-scripts allow-forms allow-modals");
    frame.style.cssText = "position:fixed;inset:0;border:0;max-width:none;max-height:none;z-index:2147483647;background:white;";
    frame.style.width = size.width + "px";
    frame.style.height = size.height + "px";
    let loaded = false;
    const finish = (payload) => {
      clearTimeout(timer);
      window.removeEventListener("message", receive);
      frame.remove();
      resolve({ ...payload, result: { ...payload.result, viewport: size.viewport } });
    };
    const receive = (event) => {
      if (event.source !== frame.contentWindow || event.data?.source !== "specpilot-runtime" || event.data.type !== "scenario-complete") return;
      finish(event.data);
    };
    const timer = setTimeout(() => finish({ result: runnerFailure(interaction, loaded ? "场景执行超时" : "场景页面加载超时", loaded ? "action" : "reset") }), Math.min(45000, remaining));
    window.addEventListener("message", receive);
    frame.onload = () => {
      loaded = true;
      frame.contentWindow.postMessage({ source: "specpilot-host", type: "run-scenario", interaction }, "*");
    };
    frame.onerror = () => finish({ result: runnerFailure(interaction, "场景页面加载失败") });
    const url = new URL(location.href);
    url.hash = "";
    frame.src = url.href;
    document.documentElement.append(frame);
  });
  let running = false;
  window.addEventListener("message", async (event) => {
    const message = event.data;
    if (event.source !== parent || running || !message || message.source !== "specpilot-host") return;
    if (message.type === "run-scenario" && message.interaction) {
      running = true;
      const initial = quality();
      const result = await run(message.interaction);
      const after = quality();
      send({ type: "scenario-complete", result, quality: { ...after, overflow: initial.overflow || after.overflow, brokenImages: Math.max(initial.brokenImages, after.brokenImages) } });
      running = false;
      return;
    }
    if (message.type !== "run-suite" || !Array.isArray(message.interactions)) return;
    running = true;
    const results = [];
    const sizes = message.allViewports
      ? [{ viewport: "desktop", width: 1440, height: 900 }, { viewport: "mobile", width: 390, height: 844 }, ...(message.interactions.some(item => item.viewports?.includes("tablet")) ? [{ viewport: "tablet", width: 768, height: 1024 }] : [])]
      : [{ viewport: viewport(), width: innerWidth, height: innerHeight }];
    const viewports = [];
    const deadline = Date.now() + 120000;
    for (const size of sizes) {
    let checks = message.allViewports ? undefined : quality();
    for (const interaction of message.interactions) {
      const skipped = interaction.viewports && !interaction.viewports.includes(size.viewport);
      const outcome = skipped
        ? { result: { interactionId: interaction.id, status: "skipped", message: "当前视口不适用，等待适用视口验收", viewport: size.viewport, phase: "applicability", resetState: "not-run" } }
        : Date.now() >= deadline
          ? { result: { ...runnerFailure(interaction, "验收总时限已到"), viewport: size.viewport } }
          : await isolatedRun(interaction, deadline - Date.now(), size);
      const result = outcome.result;
      if (outcome.quality) {
        checks ||= { ...outcome.quality };
        checks.overflow ||= outcome.quality.overflow;
        checks.brokenImages = Math.max(checks.brokenImages, outcome.quality.brokenImages);
      }
      results.push(result);
      send({ type: "interaction-result", result });
    }
    if (checks) viewports.push({ ...checks, interactionIds: message.interactions.filter(interaction => !interaction.viewports || interaction.viewports.includes(size.viewport)).map(interaction => interaction.id) });
    }
    const aggregated = message.allViewports ? message.interactions.map(interaction => {
      const applicable = results.filter(result => result.interactionId === interaction.id && result.status !== "skipped");
      return applicable.find(result => result.status === "failed") || (applicable.length
        ? { ...applicable[0], message: "适用视口交互和结果断言通过" }
        : { interactionId: interaction.id, status: "failed", message: "缺少适用视口的验收证据", phase: "applicability", resetState: "not-run", classification: "contract" });
    }) : results;
    send({ type: "suite-complete", results: aggregated, evidence: results, checks: { viewports } });
    running = false;
  });
  const quality = () => ({
    viewport: viewport(),
    width: innerWidth,
    height: innerHeight,
    overflow: Array.from(document.querySelectorAll("*")).some((node) => {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
      const rect = node.getBoundingClientRect();
      for (let parent = node; parent instanceof Element; parent = parent.parentElement) {
        const parentStyle = getComputedStyle(parent);
        const parentRect = parent.getBoundingClientRect();
        if (/^(absolute|fixed)$/.test(parentStyle.position) && (parentRect.right <= 0 || parentRect.left >= innerWidth)) return false;
        if (/(?:auto|scroll|hidden|clip)/.test(parentStyle.overflowX + " " + parentStyle.overflow)) return false;
      }
      return rect.right > innerWidth + 1 || rect.left < -1;
    }),
    brokenImages: Array.from(document.images).filter((image) => {
      const source = image.getAttribute("src") || image.getAttribute("srcset");
      return Boolean(source) && (!image.complete || image.naturalWidth === 0);
    }).length
  });
  send({ type: "ready", quality: quality() });
})();
</script>`;

export function injectPrototypeRuntime(html: string) {
  if (html.includes("data-specpilot-runtime")) return html;
  const head = /<head\b[^>]*>/i.exec(html);
  const storagePosition = head ? head.index + head[0].length : 0;
  const withStorage = `${html.slice(0, storagePosition)}${storageBridge}${html.slice(storagePosition)}`;
  const adjustedBodyEnd = withStorage.toLowerCase().lastIndexOf("</body>");
  return adjustedBodyEnd >= 0 ? `${withStorage.slice(0, adjustedBodyEnd)}${runtimeBridge}${withStorage.slice(adjustedBodyEnd)}` : `${withStorage}${runtimeBridge}`;
}

export function prototypeInteractionIds(interactions: PrototypeInteraction[]) {
  return interactions.map((interaction) => interaction.id).sort();
}
