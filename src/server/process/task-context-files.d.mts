export type TaskContextLocation = "temp" | "run";
export function taskContextDirectoryForLocation(runDirectory: string, location: TaskContextLocation): string;
export function durableTaskContextLocation(runDirectory: string, workspace: string): TaskContextLocation;
export function cleanupTaskContextDirectory(directory: string): void;
