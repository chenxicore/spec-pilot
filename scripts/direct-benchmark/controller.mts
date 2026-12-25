export type Group = 'A' | 'B' | 'C';
export type Observation = { status: 'passed' | 'failed' | 'unverified'; productFailures: string[]; infrastructureErrors: string[] };
export async function executeCase(input: { group: Group; deadline: number; maxRounds: number; signal: AbortSignal }, ports: {
  generate: (round: number, feedback?: string) => Promise<void>;
  validate: () => Promise<Observation>;
  record: (event: Record<string, unknown>) => void;
}) {
  let feedback: string | undefined, previous = '', unchanged = 0;
  for (let round = 1; round <= input.maxRounds; round++) {
    input.signal.throwIfAborted();
    if (Date.now() >= input.deadline) return { status: 'timed-out', rounds: round - 1 };
    await ports.generate(round, feedback);
    input.signal.throwIfAborted();
    if (input.group !== 'C') return { status: 'generated', rounds: round };
    let observation = await ports.validate();
    input.signal.throwIfAborted();
    // A second observation must start from clean test state; validate owns reset.
    if (observation.status !== 'passed') observation = await ports.validate();
    input.signal.throwIfAborted();
    ports.record({ type: 'acceptance', round, observation });
    if (observation.status === 'passed') return { status: 'passed', rounds: round };
    if (observation.infrastructureErrors.length || observation.status === 'unverified') return { status: 'verification-blocked', rounds: round };
    const signature = JSON.stringify(observation.productFailures);
    unchanged = signature === previous ? unchanged + 1 : 0;
    previous = signature;
    if (unchanged >= 2) return { status: 'no-progress', rounds: round };
    feedback = `独立验收的产品失败如下。保留需求与已完成行为，在同一份代码继续修复，自测后结束。\n${observation.productFailures.join('\n')}`;
  }
  return { status: 'round-limit', rounds: input.maxRounds };
}
