import type { AgentState } from "../domain/project/types";

type AgentStateListener = { listener: (state: AgentState) => void; project?: (state: AgentState) => AgentState };

const listeners = new Map<string, Set<AgentStateListener>>();

export function subscribeAgentEvents(projectId: string, listener: (state: AgentState) => void, project?: (state: AgentState) => AgentState) {
  const subscription = { listener, project };
  const projectListeners = listeners.get(projectId) || new Set<AgentStateListener>();
  projectListeners.add(subscription);
  listeners.set(projectId, projectListeners);
  return () => {
    projectListeners.delete(subscription);
    if (projectListeners.size === 0) listeners.delete(projectId);
  };
}

export function publishAgentState(projectId: string, state: AgentState) {
  const projectListeners = listeners.get(projectId);
  if (!projectListeners) return;
  projectListeners.forEach(({ listener, project }) => listener(structuredClone(project ? project(state) : state)));
}
