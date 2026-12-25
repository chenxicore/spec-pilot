import { PROTOTYPE_STUDIO_TIMEOUT_MS, PROTOTYPE_CONTRACT_RECOVERY_TIMEOUT_MS } from "./provider-config";
import { ProviderRuntimeError, throwIfCancelled } from "./provider-runtime-error";

// Reserve a recovery slot and a verification/review floor, not extra Job time.
export const PROTOTYPE_POST_EDIT_RESERVE_MS = 5 * 60_000;
export function generationBudget(signal?: AbortSignal, deadlineAt = Date.now() + PROTOTYPE_STUDIO_TIMEOUT_MS) {
  throwIfCancelled(signal);
  const controller = new AbortController();
  const expired = () => new ProviderRuntimeError("PROTOTYPE_GENERATION_TIMEOUT", "原型生成总预算已用尽，当前版本保持不变");
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  if (deadlineAt <= Date.now()) controller.abort(expired());
  const timer = setTimeout(() => controller.abort(expired()), Math.max(0, deadlineAt - Date.now()));
  const remaining = () => {
    throwIfCancelled(controller.signal);
    if (Date.now() >= deadlineAt) { controller.abort(expired()); throw expired(); }
    return deadlineAt - Date.now();
  };
  const stageTimeout = (maximum: number, reserve = 0) => {
    const value = Math.min(maximum, remaining() - reserve);
    if (value <= 0) throw new ProviderRuntimeError("PROTOTYPE_STAGE_BUDGET_EXHAUSTED", "剩余预算已预留给契约恢复与验证，本轮停止新增编辑");
    return value;
  };
  return {
    signal: controller.signal, deadlineAt, remaining, stageTimeout,
    initialEditTimeout: () => stageTimeout(PROTOTYPE_STUDIO_TIMEOUT_MS, PROTOTYPE_CONTRACT_RECOVERY_TIMEOUT_MS + PROTOTYPE_POST_EDIT_RESERVE_MS),
    recoveryTimeout: () => stageTimeout(PROTOTYPE_CONTRACT_RECOVERY_TIMEOUT_MS, PROTOTYPE_POST_EDIT_RESERVE_MS),
    dispose: () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
  };
}
