import type { FileChange } from "./types";

export type WorkspaceTurnEvidence = {
  files: FileChange[];
  documents: string[];
  previews: Array<{ path: string; status: "passed" | "failed"; detail: string }>;
  acceptance?: import("./workspace-acceptance").WorkspaceAcceptanceResult;
  commands?: { completed: number; failed: number };
  security: "passed" | "failed" | "unverified";
  reverted?: boolean;
  revertedAt?: string;
  incomplete?: boolean;
};

/** Fingerprints only; promoted from a prepared turn atomically with its completed result. */
export type WorkspaceContextBaseline = {
  version: 1;
  sections: Record<string, string>;
  images: Record<string, string>;
};

export type WorkspaceThread = {
  revisionId?: string;
  archiveToken?: string;
  binding: string;
  threadId: string;
  turnId?: string;
  contextBaseline?: WorkspaceContextBaseline;
};

export type WorkspaceTaskSource = { runId: string; root: string; entry: string; digest: string; paths: string[] };
