import {
  createSubagentProgressGate,
  type SubagentProgressEnvelope,
  type SubagentProgressInput,
} from './subagentProgress';

export interface SubagentProgressRoute {
  parentSessionKey: string;
  channelId: string;
  accountId: string;
  peerId: string;
  peerKind?: 'direct' | 'group';
  threadId?: string;
}

export interface SubagentProgressDelivery {
  idempotencyKey: string;
  channelId: string;
  accountId: string;
  peerId: string;
  peerKind?: 'direct' | 'group';
  threadId?: string;
  body: string;
}

export interface SubagentProgressReceipt {
  messageId: string;
  deliveredAt: number;
}

export type SubagentProgressSend = (
  delivery: SubagentProgressDelivery,
) => Promise<SubagentProgressReceipt>;

export type SubagentProgressDispatchResult =
  | { status: 'sent'; receipt: SubagentProgressReceipt }
  | { status: 'duplicate' }
  | { status: 'rejected' };

const readEventKey = (
  parentSessionKey: string,
  event: SubagentProgressInput,
): string | null => {
  if (
    !event ||
    event.parentSessionKey !== parentSessionKey ||
    typeof event.childSessionKey !== 'string' ||
    typeof event.childSessionId !== 'string' ||
    typeof event.runId !== 'string' ||
    !Number.isSafeInteger(event.sequence) ||
    event.sequence < 0
  ) return null;
  return JSON.stringify([
    parentSessionKey,
    event.childSessionKey.trim(),
    event.childSessionId.trim(),
    event.runId.trim(),
    event.sequence,
  ]);
};

/**
 * Dispatches admitted progress only to a route captured from trusted inbound
 * channel context. Failed sends retain the admitted envelope for safe retry.
 * Terminal results are intentionally outside this interface.
 */
export const createSubagentProgressDispatcher = (
  route: SubagentProgressRoute,
  send: SubagentProgressSend,
) => {
  const parentSessionKey = route.parentSessionKey.trim();
  const validRoute = Boolean(
    parentSessionKey &&
    route.channelId.trim() &&
    route.accountId.trim() &&
    route.peerId.trim() &&
    (route.peerKind === undefined || route.peerKind === 'direct' || route.peerKind === 'group'),
  );
  const gate = createSubagentProgressGate(parentSessionKey);
  const delivered = new Set<string>();
  const inFlight = new Set<string>();
  const retryable = new Map<string, SubagentProgressEnvelope>();

  const dispatch = async (
    event: SubagentProgressInput,
  ): Promise<SubagentProgressDispatchResult> => {
    if (!validRoute) return { status: 'rejected' };
    const key = readEventKey(parentSessionKey, event);
    if (!key) return { status: 'rejected' };
    if (delivered.has(key) || inFlight.has(key)) return { status: 'duplicate' };

    let envelope = retryable.get(key);
    if (!envelope) {
      envelope = gate.accept(event) ?? undefined;
      if (!envelope) return { status: 'rejected' };
      retryable.set(key, envelope);
    }

    inFlight.add(key);
    try {
      const receipt = await send({
        idempotencyKey: key,
        channelId: route.channelId,
        accountId: route.accountId,
        peerId: route.peerId,
        ...(route.peerKind ? { peerKind: route.peerKind } : {}),
        ...(route.threadId ? { threadId: route.threadId } : {}),
        body: envelope.body,
      });
      if (
        !receipt ||
        typeof receipt.messageId !== 'string' ||
        !receipt.messageId.trim() ||
        !Number.isFinite(receipt.deliveredAt)
      ) {
        throw new Error('Progress transport returned an invalid delivery receipt.');
      }
      delivered.add(key);
      retryable.delete(key);
      return { status: 'sent', receipt };
    } finally {
      inFlight.delete(key);
    }
  };

  return {
    dispatch,
    clearRun: (childSessionKey: string, runId: string) => {
      gate.clearRun(childSessionKey, runId);
      for (const [key, envelope] of retryable) {
        if (envelope.childSessionKey === childSessionKey && envelope.runId === runId) {
          retryable.delete(key);
        }
      }
    },
    clear: () => {
      gate.clear();
      delivered.clear();
      retryable.clear();
      inFlight.clear();
    },
  };
};
