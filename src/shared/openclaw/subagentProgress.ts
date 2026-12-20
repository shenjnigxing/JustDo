export type SubagentProgressKind = 'commentary' | 'status' | 'tool';

export interface SubagentProgressInput {
  parentSessionKey: string;
  childSessionKey: string;
  childSessionId: string;
  runId: string;
  sequence: number;
  kind: SubagentProgressKind;
  agentLabel: string;
  text: string;
}

export interface SubagentProgressEnvelope {
  idempotencyKey: string;
  parentSessionKey: string;
  childSessionKey: string;
  childSessionId: string;
  runId: string;
  sequence: number;
  kind: SubagentProgressKind;
  body: string;
}

type RunCursor = { childSessionId: string; lastSequence: number };

const nonEmpty = (value: string): string => value.trim();
const cleanSingleLine = (value: string, maxLength: number): string =>
  value.replace(/[\r\n\t]+/gu, ' ').replace(/\s{2,}/gu, ' ').trim().slice(0, maxLength);

/**
 * Admits only ordered progress events from an exact native child session/run.
 * The gate is scoped to one requester session and never handles terminal results;
 * native OpenClaw announce remains the sole completion-delivery path.
 */
export const createSubagentProgressGate = (parentSessionKey: string) => {
  const parent = nonEmpty(parentSessionKey);
  const cursors = new Map<string, RunCursor>();
  const retiredRuns = new Set<string>();

  const accept = (input: SubagentProgressInput): SubagentProgressEnvelope | null => {
    if (
      !parent ||
      typeof input?.parentSessionKey !== 'string' ||
      typeof input.childSessionKey !== 'string' ||
      typeof input.childSessionId !== 'string' ||
      typeof input.runId !== 'string' ||
      typeof input.agentLabel !== 'string' ||
      typeof input.text !== 'string' ||
      nonEmpty(input.parentSessionKey) !== parent
    ) {
      return null;
    }

    const childSessionKey = nonEmpty(input.childSessionKey);
    const childSessionId = nonEmpty(input.childSessionId);
    const runId = nonEmpty(input.runId);
    const agentLabel = cleanSingleLine(input.agentLabel, 64);
    const message = input.text.trim();

    if (
      !childSessionKey ||
      childSessionKey === parent ||
      !childSessionId ||
      !runId ||
      !agentLabel ||
      !message ||
      message.length > 4_000 ||
      !Number.isSafeInteger(input.sequence) ||
      input.sequence < 0 ||
      (input.kind !== 'commentary' && input.kind !== 'status' && input.kind !== 'tool')
    ) {
      return null;
    }

    const cursorKey = JSON.stringify([childSessionKey, runId]);
    if (retiredRuns.has(cursorKey)) return null;
    const cursor = cursors.get(cursorKey);
    if (
      cursor &&
      (cursor.childSessionId !== childSessionId || input.sequence <= cursor.lastSequence)
    ) {
      return null;
    }

    cursors.set(cursorKey, { childSessionId, lastSequence: input.sequence });
    return {
      idempotencyKey: JSON.stringify([
        parent,
        childSessionKey,
        childSessionId,
        runId,
        input.sequence,
      ]),
      parentSessionKey: parent,
      childSessionKey,
      childSessionId,
      runId,
      sequence: input.sequence,
      kind: input.kind,
      body: '🤖 [子 Agent · ' + agentLabel + ']\n' + message,
    };
  };

  const clearRun = (childSessionKey: string, runId: string): void => {
    const key = JSON.stringify([nonEmpty(childSessionKey), nonEmpty(runId)]);
    cursors.delete(key);
    retiredRuns.add(key);
  };

  const clear = (): void => {
    cursors.clear();
    retiredRuns.clear();
  };

  return { accept, clearRun, clear };
};
