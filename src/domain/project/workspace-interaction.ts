export type WorkspaceQuestion = {
  id: string; header: string; question: string; isOther: boolean; multiSelect?: boolean;
  options: Array<{ label: string; description: string }>;
};
export type WorkspaceAnswers = Record<string, { answers: string[] }>;
export type WorkspaceInteraction = { id: string; deadline: number } & (
  | { kind: "approval"; detail: string }
  | { kind: "question"; detail?: never; questions: WorkspaceQuestion[] }
);
