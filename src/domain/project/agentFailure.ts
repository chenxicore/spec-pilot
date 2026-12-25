export const PROVIDER_FAILURE_MESSAGE_MAX_LENGTH = 800;

export function redactProviderFailureSecrets(message: string) {
  return message
    .replace(/((?:authorization|proxy-authorization)\s*[:=]\s*(?:bearer|basic)\s+)[^\s,;]+/gi, "$1[redacted]")
    .replace(/((?:api[-_ ]?key|(?:access|refresh|id)[-_ ]?token|client[-_ ]?secret|private[-_ ]?key|token|secret|password|cookie|set-cookie)\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1[redacted]")
    .replace(/([?&](?:api[-_ ]?key|(?:access|refresh)[-_ ]?token|token|signature|sig)=)[^&\s]+/gi, "$1[redacted]")
    .replace(/\b(?:eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}|(?:sk|rk|pk)-[a-zA-Z0-9_-]{12,})\b/g, "[redacted]");
}

function isProviderStartupNoise(line: string) {
  return /^Reading additional input from stdin\.\.\.$/i.test(line)
    || /\bWARN\b.*(?:codex_core_plugins|codex_core_skills|codex_rollout)::/i.test(line)
    || /^OpenAI Codex v\S+$/i.test(line)
    || /^(?:-{4,}|workdir:|model:|provider:|approval:|sandbox:|reasoning effort:|reasoning summaries:)/i.test(line);
}

export function isProviderCapacityMessage(message: string) {
  return /(?:selected model is at capacity|model (?:is )?at capacity|capacity (?:is )?(?:currently )?(?:full|limited|unavailable)|provider 当前容量已满)/i.test(message);
}

export function isProviderUnavailableMessage(message: string) {
  return isProviderCapacityMessage(message)
    || /(?:stream disconnected|upstream (?:request )?failed|upstream service temporarily unavailable|HTTP\s*5\d\d|status\s*5\d\d|(?:our\s+)?servers?\s+(?:are\s+)?(?:currently\s+)?overloaded|reconnecting(?:\.\.\.|\b))/i.test(message);
}

export function compactProviderFailureMessage(message: string, fallback = "Provider 执行失败") {
  const normalized = redactProviderFailureSecrets(message).replace(/\r/g, "").trim();
  if (!normalized) return fallback;
  if (isProviderCapacityMessage(normalized)) return "Provider 当前容量已满，自动重试后仍未恢复";
  if (isProviderUnavailableMessage(normalized)) return "Provider 上游服务连接中断，自动重试后仍未恢复";
  const lines = normalized.split("\n").map((line) => line.trim()).filter(Boolean);
  const meaningfulLines = lines.filter((line) => !isProviderStartupNoise(line));
  const failureLines = meaningfulLines.filter((line) => /(?:ERROR|error|failed|failure|fatal|unavailable|timeout|timed out|exit(?:ed)?|断开|失败|超时|退出)/i.test(line));
  const selected = (failureLines.length ? failureLines : meaningfulLines.length ? meaningfulLines : lines).slice(-4);
  const summary = [...new Set(selected)].join("；");
  return summary.length > PROVIDER_FAILURE_MESSAGE_MAX_LENGTH
    ? `…${summary.slice(-(PROVIDER_FAILURE_MESSAGE_MAX_LENGTH - 1))}`
    : summary;
}
