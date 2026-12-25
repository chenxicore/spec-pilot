export type PublicEventReader = {
  read<T = Record<string, unknown>>(after?: number, options?: { compact?: boolean }): Array<T & { sequence: number; at: string }>;
  has(type: string): boolean;
};
export function createPublicEventReader(directory: string): PublicEventReader;
export function readPublicEvents<T = Record<string, unknown>>(directory: string, after?: number, options?: { compact?: boolean }): Array<T & { sequence: number; at: string }>;
export function createPublicEventJournal(directory: string, secrets?: string[]): { append<T extends object>(event: T): T & { sequence: number; at: string } };
