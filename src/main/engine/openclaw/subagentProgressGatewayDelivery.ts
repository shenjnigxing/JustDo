import { createHash } from 'crypto';

import type { NormalizedAgentEvent } from '../../../shared/openclaw/agentEvent';
import {
  createSubagentProgressDispatcher,
  type SubagentProgressReceipt,
} from '../../../shared/openclaw/subagentProgressDispatcher';
import type { GatewayClientLike } from '../gateway/types';

type SessionRow = Record<string, unknown>;
type DeliveryContext = {
  channel?: unknown;
  to?: unknown;
  accountId?: unknown;
  threadId?: unknown;
};
type Route = {
  channelId: string;
  accountId: string;
  peerId: string;
  threadId?: string;
  peerKind?: 'direct' | 'group';
};
type ParentRoute = {
  route: Route;
  dispatcher: ReturnType<typeof createSubagentProgressDispatcher>;
};

const readString = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Reads the inbound conversation type from the native session row.
 * OpenClaw stores it as `chatType` on the row, and repeats it on the
 * canonical route target and the inbound origin. `peerKind` only carries the
 * route peer shape, so it is the last fallback.
 */
const readConversationKind = (row: SessionRow): 'direct' | 'group' | undefined => {
  const route = isRecord(row.route) ? row.route : undefined;
  const target = route && isRecord(route.target) ? route.target : undefined;
  const origin = isRecord(row.origin) ? row.origin : undefined;
  for (const candidate of [row.chatType, target?.chatType, origin?.chatType, row.peerKind]) {
    const value = readString(candidate).toLowerCase();
    if (value === 'direct' || value === 'dm') return 'direct';
    if (value === 'group' || value === 'channel') return 'group';
  }
  return undefined;
};

const readDeliveryRoute = (row: SessionRow): Route | null => {
  const context = row.deliveryContext as DeliveryContext | undefined;
  if (!context || typeof context !== 'object') return null;
  const channelId = readString(context.channel);
  const accountId = readString(context.accountId);
  const peerId = readString(context.to);
  const threadId = typeof context.threadId === 'number' && Number.isFinite(context.threadId)
    ? String(context.threadId)
    : readString(context.threadId);
  const peerKind = readConversationKind(row);
  if (channelId !== 'openclaw-weixin' || !accountId || !peerId) return null;
  return {
    channelId,
    accountId,
    peerId,
    ...(threadId ? { threadId } : {}),
    ...(peerKind ? { peerKind } : {}),
  };
};

/**
 * Reads the real Gateway `send` result. The Gateway resolves the method
 * result to the delivery payload ({ runId, messageId, channel, ... }); a
 * wrapping envelope is tolerated. A receipt without a message id, or one
 * reported for another channel, is not evidence of delivery.
 */
const readReceipt = (value: unknown, expectedChannel: string): SubagentProgressReceipt => {
  if (!isRecord(value)) throw new Error('Gateway send returned no receipt.');
  const payload = isRecord(value.payload) ? value.payload : value;
  const messageId = readString(payload.messageId);
  if (!messageId) throw new Error('Gateway send returned no message ID.');
  const channel = readString(payload.channel);
  if (channel && channel !== expectedChannel) {
    throw new Error('Gateway send receipt reported a different channel.');
  }
  return { messageId, deliveredAt: Date.now() };
};

const readSession = async (
  client: GatewayClientLike,
  key: string,
): Promise<SessionRow | null> => {
  const response = await client.request<{ session?: SessionRow | null }>('sessions.describe', { key });
  const row = response?.session;
  if (!row || row.key !== key) return null;
  return row;
};

/**
 * Converts only native child assistant deltas into direct Weixin sends.
 * Both ends of the parent/child relationship are re-read from Gateway session
 * records; channel, account and recipient are never accepted from model output.
 */
export class SubagentProgressGatewayDelivery {
  private client: GatewayClientLike | null = null;
  private readonly parents = new Map<string, Promise<ParentRoute | null>>();
  private readonly childLabels = new Map<string, Promise<string | null>>();

  async observe(event: NormalizedAgentEvent, client: GatewayClientLike | null): Promise<void> {
    if (!client || !event.sessionKey || !event.sessionId || !event.spawnedBy) return;
    const parentKey = event.spawnedBy.trim();
    const childKey = event.sessionKey.trim();
    if (!parentKey || !childKey || parentKey === childKey) return;

    if (this.client !== client) {
      this.client = client;
      this.parents.clear();
      this.childLabels.clear();
    }

    const phase = typeof event.data.phase === 'string' ? event.data.phase : '';
    if (event.stream === 'lifecycle' && (phase === 'end' || phase === 'error')) {
      const parent = await this.resolveParent(client, parentKey, childKey, event.sessionId, event.runId);
      parent?.dispatcher.clearRun(childKey, event.runId);
      // Keep the retired-run gate so a late replay cannot recreate a fresh dispatcher.
      return;
    }

    // Assistant deltas are incremental. Never forward cumulative snapshots,
    // tool output, thinking, lifecycle text, or terminal chat/announce payloads.
    if (
      event.deliveryEvent !== 'agent' ||
      event.stream !== 'assistant' ||
      typeof event.data.delta !== 'string' ||
      !event.data.delta.trim()
    ) return;

    const [parent, agentLabel] = await Promise.all([
      this.resolveParent(client, parentKey, childKey, event.sessionId, event.runId),
      this.resolveChildLabel(client, childKey, event.sessionId, parentKey),
    ]);
    if (!parent || !agentLabel) return;

    await parent.dispatcher.dispatch({
      parentSessionKey: parentKey,
      childSessionKey: childKey,
      childSessionId: event.sessionId,
      runId: event.runId,
      sequence: event.agentSeq,
      kind: 'commentary',
      agentLabel,
      text: event.data.delta,
    });
  }

  clear(): void {
    for (const parent of this.parents.values()) {
      void parent.then(value => value?.dispatcher.clear()).catch(() => {});
    }
    this.parents.clear();
    this.childLabels.clear();
    this.client = null;
  }

  private parentRouteKey(
    parentKey: string,
    childKey: string,
    childSessionId: string,
    runId: string,
  ): string {
    return JSON.stringify([parentKey, childKey, childSessionId, runId]);
  }

  private resolveParent(
    client: GatewayClientLike,
    parentKey: string,
    childKey: string,
    childSessionId: string,
    runId: string,
  ): Promise<ParentRoute | null> {
    const cacheKey = this.parentRouteKey(parentKey, childKey, childSessionId, runId);
    const existing = this.parents.get(cacheKey);
    if (existing) return existing;
    const pending = (async (): Promise<ParentRoute | null> => {
      const row = await readSession(client, parentKey);
      if (!row) return null;
      const route = readDeliveryRoute(row);
      if (!route) return null;
      const dispatcher = createSubagentProgressDispatcher(
        {
          parentSessionKey: parentKey,
          channelId: route.channelId,
          accountId: route.accountId,
          peerId: route.peerId,
          ...(route.peerKind ? { peerKind: route.peerKind } : {}),
          ...(route.threadId ? { threadId: route.threadId } : {}),
        },
        async delivery => {
          const response = await client.request('send', {
            channel: delivery.channelId,
            accountId: delivery.accountId,
            to: delivery.peerId,
            ...(delivery.threadId ? { threadId: delivery.threadId } : {}),
            message: delivery.body,
            idempotencyKey: createHash('sha256').update(delivery.idempotencyKey).digest('hex'),
          });
          return readReceipt(response, delivery.channelId);
        },
      );
      return { route, dispatcher };
    })();
    this.parents.set(cacheKey, pending);
    void pending.then(value => {
      if (!value && this.parents.get(cacheKey) === pending) this.parents.delete(cacheKey);
    }).catch(() => {
      if (this.parents.get(cacheKey) === pending) this.parents.delete(cacheKey);
    });
    return pending;
  }

  private resolveChildLabel(
    client: GatewayClientLike,
    childKey: string,
    childSessionId: string,
    parentKey: string,
  ): Promise<string | null> {
    const cacheKey = JSON.stringify([childKey, childSessionId, parentKey]);
    const existing = this.childLabels.get(cacheKey);
    if (existing) return existing;
    const pending = (async () => {
      const row = await readSession(client, childKey);
      const spawnedBy = readString(row?.spawnedBy);
      const parentSessionKey = readString(row?.parentSessionKey);
      if (
        !row ||
        row.sessionId !== childSessionId ||
        (spawnedBy && parentSessionKey && spawnedBy !== parentSessionKey) ||
        (spawnedBy || parentSessionKey) !== parentKey
      ) return null;
      return readString(row.label) ||
        readString(row.displayName) ||
        readString(row.derivedTitle) ||
        readString(row.agentId) ||
        '子任务';
    })();
    this.childLabels.set(cacheKey, pending);
    void pending.then(value => {
      if (!value && this.childLabels.get(cacheKey) === pending) this.childLabels.delete(cacheKey);
    }).catch(() => {
      if (this.childLabels.get(cacheKey) === pending) this.childLabels.delete(cacheKey);
    });
    return pending;
  }
}
