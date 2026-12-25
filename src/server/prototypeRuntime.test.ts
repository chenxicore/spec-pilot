import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { injectPrototypeRuntime } from "./prototypeRuntime";
import type { PrototypeInteractionResult } from "../domain/project/types";

describe("prototype runtime interaction checks", () => {
  it("installs storage before application head scripts", () => {
    const html = injectPrototypeRuntime('<!doctype html><html><head><script>localStorage.getItem("tasks")</script></head><body></body></html>');
    expect(html.indexOf("data-specpilot-storage")).toBeLessThan(html.indexOf('localStorage.getItem("tasks")'));
    expect(html).toContain('"sessionStorage"');
  });
  let receive: (event: MessageEvent) => Promise<void>;
  let messages: Array<{ type?: string; result?: PrototypeInteractionResult; quality?: { viewport: string; overflow: boolean; brokenImages: number } }>;

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<button id="trigger">Submit</button><div id="result">Saved</div>';
    messages = [];
    vi.spyOn(window, "postMessage").mockImplementation(message => { messages.push(message); });
    vi.spyOn(window, "addEventListener").mockImplementation((type, listener) => {
      if (type === "message") receive = listener as unknown as typeof receive;
    });
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ left: 10, right: 110, top: 10, bottom: 50, width: 100, height: 40 } as DOMRect);
    vi.stubGlobal("innerWidth", 1440);
    vi.stubGlobal("innerHeight", 900);
    Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: vi.fn(() => document.querySelector("#trigger")) });
    const script = injectPrototypeRuntime("<html><body></body></html>").match(/<script data-specpilot-runtime>([\s\S]*?)<\/script>/)![1];
    new Function(script)();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
    delete (document as Partial<Document>).elementFromPoint;
    document.body.innerHTML = "";
  });

  function start(source: MessageEventSource = window, interaction: { id: string; steps: Array<{ action: string; selector: string }>; expected: { selector: string; text?: string; hidden?: boolean; attribute?: { name: string; value: string } } } = { id: "submit", steps: [{ action: "click", selector: "#trigger" }], expected: { selector: "#result", text: "Saved" } }) {
    return receive({ source, data: { source: "specpilot-host", type: "run-scenario", interaction } } as MessageEvent);
  }

  async function result() {
    const pending = start();
    await vi.advanceTimersByTimeAsync(4000);
    await pending;
    return messages.find(message => message.type === "scenario-complete")!.result!;
  }

  it("passes visible controls and visible matching results", async () => {
    expect((await result()).status).toBe("passed");
    expect(messages.find(message => message.type === "ready")?.quality).toEqual(expect.objectContaining({ viewport: "desktop", overflow: false, brokenImages: 0 }));
    expect(messages.find(message => message.type === "scenario-complete")?.quality).toEqual(expect.objectContaining({ viewport: "desktop", overflow: false, brokenImages: 0 }));
  });

  it.each([
    ['<b>SKU-42</b><br><small>已保存</small>', 'SKU-42 已保存', "passed"],
    ['<div>SKU-42</div><div>已保存</div>', 'SKU-42\n已保存', "passed"],
    ['<table><tbody><tr><td>SKU-42</td><td>已保存</td></tr></tbody></table>', ' SKU-42\t已保存 ', "passed"],
    ['<span>SKU-</span><b>42</b>&nbsp;已保存', 'SKU-42 已保存', "passed"],
    ['<span>SKU-</span><b>42</b> 已保存', 'SKU- 42 已保存', "failed"],
    ['SKU-43 已保存', 'SKU-42 已保存', "failed"]
  ])("compares visible text without changing inline keys (%s)", async (markup, text, status) => {
    document.querySelector("#result")!.innerHTML = markup;
    const pending = start(window, { id: "record", steps: [], expected: { selector: "#result", text } });
    await vi.advanceTimersByTimeAsync(4000); await pending;
    expect(messages.find(message => message.type === "scenario-complete")?.result?.status).toBe(status);
  });

  it.each([
    '<span hidden>SKU-42</span>', '<span style="display:none">SKU-42</span>',
    '<span style="visibility:hidden">SKU-42</span>', '<span style="opacity:0">SKU-42</span>',
    '<span aria-hidden="true">SKU-42</span>', '<span inert>SKU-42</span>',
    '<script type="application/json">"SKU-42"</script>', '<style>/* SKU-42 */</style>',
    '<template>SKU-42</template>'
  ])("does not accept a business key found only in excluded descendants: %s", async markup => {
    document.querySelector("#result")!.innerHTML = `SKU-99 已保存${markup}`;
    const pending = start(window, { id: "record", steps: [], expected: { selector: "#result", text: "SKU-42" } });
    await vi.advanceTimersByTimeAsync(4000); await pending;
    expect(messages.find(message => message.type === "scenario-complete")?.result).toMatchObject({ status: "failed", diagnostic: { target: { text: "SKU-99 已保存" } } });
  });

  it("asserts an initial state without a synthetic click", async () => {
    const pending = start(window, { id: "initial", steps: [], expected: { selector: "#result", text: "Saved" } });
    await vi.advanceTimersByTimeAsync(4000);
    await pending;
    expect(messages.find(message => message.type === "scenario-complete")?.result).toMatchObject({ interactionId: "initial", status: "passed" });
  });

  it("checks an attribute even when the target is intentionally hidden", async () => {
    const target = document.querySelector<HTMLElement>("#result")!;
    target.hidden = true;
    target.setAttribute("disabled", "");
    const pending = start(window, { id: "disabled", steps: [], expected: { selector: "#result", hidden: true, attribute: { name: "disabled", value: "" } } });
    await vi.advanceTimersByTimeAsync(4000);
    await pending;
    expect(messages.find(message => message.type === "scenario-complete")?.result).toMatchObject({ interactionId: "disabled", status: "passed" });
  });

  it.each(["hidden", "opacity", "ancestor", "disabled", "offscreen", "covered"])("rejects a %s operation target without firing its handler", async kind => {
    const trigger = document.querySelector<HTMLButtonElement>("#trigger")!;
    const click = vi.fn();
    trigger.onclick = click;
    if (kind === "hidden") trigger.hidden = true;
    if (kind === "opacity") trigger.style.opacity = "0";
    if (kind === "ancestor") document.body.setAttribute("aria-hidden", "true");
    if (kind === "disabled") trigger.disabled = true;
    if (kind === "offscreen") vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({ left: -100, right: -10, top: 10, bottom: 50 } as DOMRect);
    if (kind === "covered") vi.mocked(document.elementFromPoint).mockReturnValue(document.body);
    expect((await result()).status).toBe("failed");
    expect(click).not.toHaveBeenCalled();
    document.body.removeAttribute("aria-hidden");
  });

  it("records the rendered node that covers a visible control", async () => {
    const cover = document.createElement("aside");
    cover.id = "mobile-drawer";
    cover.textContent = "菜单";
    document.body.append(cover);
    vi.mocked(document.elementFromPoint).mockReturnValue(cover);
    const observed = await result();
    expect(observed).toMatchObject({
      status: "failed",
      message: "操作入口被遮挡：#trigger",
      diagnostic: { obstructing: { tag: "aside", id: "mobile-drawer", text: "菜单", visible: true } }
    });
  });

  it("rejects matching text inside a hidden result", async () => {
    document.querySelector<HTMLElement>("#result")!.hidden = true;
    expect(await result()).toMatchObject({ status: "failed", message: "结果尚未显示：#result", diagnostic: { selector: "#result", matches: 1, target: { visible: false, text: "Saved" } } });
  });

  it("reports the exact failed step and actual rendered keys without echoing secret attributes", async () => {
    document.body.insertAdjacentHTML("beforeend", `<article data-record="actual-key" data-token="SECRET" data-description="${"x".repeat(400)}">${"Record ".repeat(100)}</article><input type="password" name="password" value="PASSWORD_SECRET">`);
    const pending = start(window, { id: "new-record", steps: [{ action: "click", selector: "#trigger" }, { action: "click", selector: '[data-record="guessed-key"]' }], expected: { selector: "#result", text: "Saved" } });
    await vi.advanceTimersByTimeAsync(4000); await pending;
    const observed = messages.find((message) => message.type === "scenario-complete")!.result!;
    expect(observed).toMatchObject({ status: "failed", phase: "action", diagnostic: { step: 2, selector: '[data-record="guessed-key"]', matches: 0, related: [{ attributes: { "data-record": "actual-key" } }] } });
    expect(observed.diagnostic?.related[0].text.length).toBeLessThanOrEqual(160);
    expect(observed.diagnostic?.related[0].attributes["data-description"].length).toBe(100);
    expect(JSON.stringify(observed.diagnostic)).not.toContain("SECRET");
  });

  it("waits for asynchronous results instead of reading the initial shell", async () => {
    const output = document.querySelector<HTMLElement>("#result")!;
    output.hidden = true;
    document.querySelector<HTMLElement>("#trigger")!.onclick = () => {
      setTimeout(() => { output.hidden = false; }, 600);
    };
    expect((await result()).status).toBe("passed");
  });

  it("waits for a delayed control to become available", async () => {
    const trigger = document.querySelector<HTMLButtonElement>("#trigger")!;
    trigger.disabled = true;
    setTimeout(() => { trigger.disabled = false; }, 300);
    expect((await result()).status).toBe("passed");
  });

  it("ignores messages outside the host and duplicate runs", async () => {
    await start({} as Window);
    expect(messages).toHaveLength(1);
    const first = start();
    await start();
    await vi.advanceTimersByTimeAsync(4000);
    await first;
    expect(messages.filter(message => message.type === "scenario-complete")).toHaveLength(1);
  });
});

describe("prototype runtime isolated suite", () => {
  let hostReceive: (event: MessageEvent) => Promise<void>;
  let childReceive: (event: MessageEvent) => void;
  const interaction = { id: "submit", steps: [{ action: "click", selector: "#trigger" }], expected: { selector: "#result", text: "Saved" } };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("innerWidth", 1440);
    vi.stubGlobal("innerHeight", 900);
    vi.spyOn(window, "postMessage").mockImplementation(() => {});
    vi.spyOn(window, "addEventListener").mockImplementation((type, listener) => {
      if (type === "message") {
        if (!hostReceive) hostReceive = listener as unknown as typeof hostReceive;
        else childReceive = listener as unknown as typeof childReceive;
      }
    });
    new Function(injectPrototypeRuntime("<body></body>").match(/<script data-specpilot-runtime>([\s\S]*?)<\/script>/)![1])();
  });

  afterEach(() => {
    hostReceive = undefined!;
    document.querySelectorAll("iframe").forEach(frame => frame.remove());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function start(interactions = [interaction]) {
    return hostReceive(new MessageEvent("message", { source: window, data: { source: "specpilot-host", type: "run-suite", interactions } }));
  }

  it("skips an inapplicable viewport without loading or executing a scene", async () => {
    await start([{ ...interaction, viewports: ["mobile"] } as typeof interaction]);
    expect(document.querySelector("iframe")).toBeNull();
    expect(window.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "suite-complete", results: [expect.objectContaining({ status: "skipped", viewport: "desktop", phase: "applicability", resetState: "not-run" })] }), "*");
  });

  it("creates a fresh opaque frame per scenario and ignores unrelated messages", async () => {
    const pending = start([interaction, { ...interaction, id: "second" }]);
    const first = document.querySelector("iframe")!;
    expect(first.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(first.style.width).toBe("1440px");
    childReceive(new MessageEvent("message", { source: window, data: { source: "specpilot-runtime", type: "scenario-complete" } }));
    expect(first.isConnected).toBe(true);
    const finish = (frame: HTMLIFrameElement, id: string) => childReceive({ source: frame.contentWindow, data: { source: "specpilot-runtime", type: "scenario-complete", result: { interactionId: id, status: "passed" }, quality: { overflow: id === "submit", brokenImages: 0 } } } as MessageEvent);
    finish(first, "submit");
    await Promise.resolve();
    const second = document.querySelector("iframe")!;
    expect(first.isConnected).toBe(false);
    expect(second).not.toBe(first);
    finish(second, "second");
    await pending;
    expect(document.querySelector("iframe")).toBeNull();
    expect(window.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "suite-complete", checks: { viewports: [expect.objectContaining({ overflow: true, interactionIds: ["submit", "second"] })] } }), "*");
  });

  it("bounds stalled page loads and reports reset failures", async () => {
    const pending = start();
    await vi.advanceTimersByTimeAsync(45000);
    await pending;
    expect(document.querySelector("iframe")).toBeNull();
    expect(window.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "suite-complete", results: [expect.objectContaining({ status: "failed", phase: "reset", resetState: "failed", classification: "runner" })] }), "*");
  });
});
