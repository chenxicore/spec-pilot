export type PlanningStage = "preparing" | "reading" | "deciding" | "writing" | "checking" | "revising";

export type PlanningUpdate = {
  stage: PlanningStage;
  preview?: string;
  detail?: string;
};

export type PlanningRun = {
  id: string;
  projectId: string;
  status: "running" | "completed" | "failed";
  startedAt: number;
  finishedAt?: number;
  stage: PlanningStage;
  preview?: string;
  details: string[];
  error?: string;
};
