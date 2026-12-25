// Implemented in the sandboxed workspace transport. A CLI's generic --resume
// flag alone does not establish a resumable workspace session.
const oneShot = {
  sessionTransport: "none", nativeThread: false, steer: "replace", interactiveApproval: false,
  handoff: "history"
} as const;
const appServer = {
  sessionTransport: "app-server", nativeThread: true, steer: "in-turn", interactiveApproval: true,
  handoff: "delta"
} as const;
export function workspaceAgentCapabilities(providerId: string | undefined) {
  if (providerId === "codex") return appServer;
  if (providerId === "claude") return { ...oneShot, nativeThread: true, steer: "in-turn", interactiveApproval: true, sessionTransport: "private-transcript" } as const;
  if (providerId === "antigravity") return { ...oneShot, nativeThread: true, interactiveApproval: true, sessionTransport: "private-antigravity", handoff: "delta" } as const;
  if (providerId === "pi") return { ...oneShot, steer: "in-turn" } as const;
  if (providerId === "kimi" || providerId === "hermes") return { ...oneShot, interactiveApproval: true } as const;
  return oneShot;
}
