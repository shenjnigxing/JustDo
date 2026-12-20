import {
  createSubagentProgressGate,
  type SubagentProgressInput,
} from './subagentProgress';

export interface SubagentProgressRoute {
  parentSessionKey: string;
  channelId: string;
  accountId: string;
  peerId: string;
  peerKind: 'direct' | 'group';
}

export interface SubagentProgressDelivery {
  idempotencyKey: string;
  channelId: string;
  accountId: string;
  peerId: string;
  peerKind: 'direct' | 'group';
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

/**
 * Dispatches admitted progress only to a route captured from trusted inbound
 * channel context. The route is immutable for this dispatcher's lifetime.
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
    (route.peerKind === 'direct' || route.peerKind === 'group'),
  );
  const gate = createSubagentProgressGate(parentSessionKey);
  const delivered = new Set<string>();
  const inFlight = new Set<string>();

  const dispatch = async (
    event: SubagentProgressInput,
  ): Promise<SubagentProgressDispatchResult> => {
    if (!validRoute) return { status: 'rejected' };
    const envelope = gate.accept(event);
    if (!envelope) return { status: 'rejected' };
    const key = envelope.idempotencyKey;
    if (delivered.has(key) || inFlight.has(key)) return { status: 'duplicate' };

    inFlight.add(key);
    try {
      const receipt = await send({
        idempotencyKey: key,
        channelId: route.channelId,
        accountId: route.accountId,
        peerId: route.peerId,
        peerKind: route.peerKind,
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
      return { status: 'sent', receipt };
    } finally {
      inFlight.delete(key);
    }
  };

  return {
    dispatch,
    clearRun: gate.clearRun,
    clear: () => {
      gate.clear();
      delivered.clear();
      inFlight.clear();
    },
  };
};
