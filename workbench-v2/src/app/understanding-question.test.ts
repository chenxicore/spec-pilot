import { describe, expect, it } from "vitest";
import { understandingQuestion } from "./understanding-question";

const select = (questions: string[], missing: string[] = [], scope: string[] = []) =>
  understandingQuestion({ summary: "", scope, missing, analysis: { questions, missing: [] } });

describe("understandingQuestion", () => {
  it("prefers a specific scope decision to unrelated presentation choices or a missing label", () => {
    expect(select(["界面用什么颜色？", "本轮必须兼容哪个输入协议？"], ["部署环境"]))
      .toBe("本轮必须兼容哪个输入协议？");
  });
  it("shows one question, preserving an authored choice rather than flattening it to a missing label", () => {
    expect(select(["问题：是复用现有接口还是重新设计？何时上线？"], ["输入格式"])).toBe("是复用现有接口还是重新设计？");
  });
  it("turns evidence gaps into a request for an actual reference", () => {
    expect(select([], ["当前项目的协议约束、版本要求与相关实现材料"])).toContain("指出作为依据的文件或文档");
    expect(select([], ["代表性输入样例"])).toBe("可以提供一份代表性输入样例作为参考吗？");
  });
  it("makes a concrete missing topic answerable and ignores empty or non-user-facing data", () => {
    expect(select([], ["实际部署环境待确认"])).toBe("这次要部署在哪种环境里？");
    expect(select([], ["目标受众"])).toBe("这次优先服务哪类用户？");
    expect(select([""], ["暂无", '{"request": "internal"}'])).toBeUndefined();
    expect(select([])).toBeUndefined();
  });
  it("narrows a list of outstanding decisions to a single actionable topic", () => {
    expect(select([], ["人工介入节点、自动运行边界、循环终止条件与资源预算"])).toBe("哪些步骤需要先由人确认，再继续执行？");
    expect(select([], ["验收标准、接口约束与输入样例"])).toBe("可以提供一份输入样例作为参考吗？");
  });
  it("leaves an authored question with coordinated subjects intact", () => {
    expect(select(["角色 A、B 如何分工？"])).toBe("角色 A、B 如何分工？");
    expect(select([], ["甲、乙两方的职责"])).toBe("你希望这次怎么处理「甲、乙两方的职责」？");
  });
  it("does not ask again about an explicitly stated scope fact", () => {
    expect(select(["本轮是否需要兼容 CSV？"], [], ["兼容 CSV"])).toBeUndefined();
    expect(select(["支持离线工作"], ["目标客户"], ["支持离线工作"])).toBe("这次优先服务哪类用户？");
  });
  it("does not ask to name an audience already recorded in the analysis", () => {
    expect(understandingQuestion({ scope: [], summary: "", missing: ["目标用户"], analysis: {
      users: ["运营专员：复核报表"], missing: [], questions: ["目标用户是谁？"],
    } })).toBeUndefined();
  });
  it("retains a genuine question when the topic is only mentioned, not answered", () => {
    expect(select(["使用哪种验收样例？"], [], ["根据验收样例复核输出"])).toBe("使用哪种验收样例？");
  });
});
