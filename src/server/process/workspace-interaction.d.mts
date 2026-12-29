import type { WorkspaceQuestion, WorkspaceAnswers } from '../../domain/project/workspace-interaction';
export function interactionSafe(value: unknown, secrets?: readonly string[], maxChars?: number): boolean;
export function referenceSafe(value: unknown, secrets: readonly string[], maxChars: number): boolean;
export function normalizeQuestions(value: unknown): WorkspaceQuestion[] | undefined;
export function validQuestionAnswers(questions: WorkspaceQuestion[], answers: unknown, secrets?: readonly string[]): answers is WorkspaceAnswers;
