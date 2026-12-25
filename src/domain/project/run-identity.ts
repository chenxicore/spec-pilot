/** One execution identity carried by tasks and project conversations into the supervisor. */
export type AgentRunIdentity = {
  runId: string;
  projectId: string;
  kind: "implementation" | "conversation";
  clientRequestId?: string;
};
