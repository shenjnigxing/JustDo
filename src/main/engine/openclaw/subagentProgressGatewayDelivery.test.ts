import { describe, expect, it, vi } from 'vitest';

import type { NormalizedAgentEvent } from '../../../shared/openclaw/agentEvent';
import type { GatewayClientLike } from '../gateway/types';
import { SubagentProgressGatewayDelivery } from './subagentProgressGatewayDelivery';

const parentKey = 'agent:main:openclaw-weixin:dm:peer-1';
const childKey = 'agent:main:subagent:task-1';
const parent = {
  key: parentKey,
  deliveryContext: {
    channel: 'openclaw-weixin',
    accountId: 'wx-account-1',
    to: 'peer-1',
    threadId: 'thread-1',
  },
  peerKind: 'direct',
};
const child = {
  key: childKey,
  sessionId: 'child-session-1',
  spawnedBy: parentKey,
  label: 'Researcher',
};

const event = (overrides: Partial<NormalizedAgentEvent> = {}): NormalizedAgentEvent => ({
  runId: 'run-1',
  sessionKey: childKey,
  sessionId: 'child-session-1',
  lifecycleGeneration: 'generation-1',
  agentId: 'main',
  spawnedBy: parentKey,
  agentSeq: 1,
  frameSeq: 1,
  deliveryEvent: 'agent',
  stream: 'assistant',
  timestamp: 1,
  data: { delta: '正在检索资料' },
  ...overrides,
});

const client = (rows: Record<string, unknown>, sendResult: unknown = {
  runId: 'run-1',
  messageId: 'wx-message-1',
  channel: 'openclaw-weixin',
}) => {
  const request = vi.fn(async (method: string, params?: unknown) => {
    if (method === 'sessions.describe') {
      const key = (params as { key: string }).key;
      return { session: rows[key] ?? null };
    }
    if (method === 'send') return sendResult;
    throw new Error('unexpected method: ' + method);
  });
  return { request } as unknown as GatewayClientLike & { request: ReturnType<typeof vi.fn> };
};

describe('SubagentProgressGatewayDelivery', () => {
  it('sends only child assistant deltas to the exact Weixin route in the parent row', async () => {
    const gateway = client({ [parentKey]: parent, [childKey]: child });
    const delivery = new SubagentProgressGatewayDelivery();

    await delivery.observe(event(), gateway);

    const sendCall = gateway.request.mock.calls.find(([method]) => method === 'send');
    expect((sendCall?.[1] as { idempotencyKey?: string } | undefined)?.idempotencyKey)
      .toMatch(/^[a-f0-9]{64}$/u);
    expect(gateway.request).toHaveBeenCalledWith('send', expect.objectContaining({
      channel: 'openclaw-weixin',
      accountId: 'wx-account-1',
      to: 'peer-1',
      threadId: 'thread-1',
      message: '🤖 [子 Agent · Researcher]\n正在检索资料',
      idempotencyKey: expect.any(String),
    }));
  });

  it('fails closed when parent delivery context is absent or not Weixin', async () => {
    const noContext = client({ [parentKey]: { key: parentKey }, [childKey]: child });
    const otherChannel = client({
      [parentKey]: { key: parentKey, deliveryContext: { channel: 'telegram', accountId: 'a', to: 'p' } },
      [childKey]: child,
    });
    const delivery = new SubagentProgressGatewayDelivery();

    await delivery.observe(event(), noContext);
    await delivery.observe(event(), otherChannel);

    expect(noContext.request).not.toHaveBeenCalledWith('send', expect.anything());
    expect(otherChannel.request).not.toHaveBeenCalledWith('send', expect.anything());
  });

  it('rejects child rows with a different session incarnation or ancestry', async () => {
    const gateway = client({
      [parentKey]: parent,
      [childKey]: { ...child, sessionId: 'replacement-session', spawnedBy: 'other-parent' },
    });
    const delivery = new SubagentProgressGatewayDelivery();

    await delivery.observe(event(), gateway);

    expect(gateway.request).not.toHaveBeenCalledWith('send', expect.anything());
  });

  it('does not forward when the child row is missing or ancestry is inconsistent', async () => {
    const missing = client({ [parentKey]: parent });
    const inconsistent = client({
      [parentKey]: parent,
      [childKey]: { ...child, parentSessionKey: 'other-parent' },
    });
    const delivery = new SubagentProgressGatewayDelivery();

    await delivery.observe(event(), missing);
    await delivery.observe(event(), inconsistent);

    expect(missing.request).not.toHaveBeenCalledWith('send', expect.anything());
    expect(inconsistent.request).not.toHaveBeenCalledWith('send', expect.anything());
  });

  it('does not forward snapshots, tools, thinking or session.tool deltas', async () => {
    const gateway = client({ [parentKey]: parent, [childKey]: child });
    const delivery = new SubagentProgressGatewayDelivery();

    await delivery.observe(event({ data: { text: 'snapshot only' } }), gateway);
    await delivery.observe(event({ stream: 'tool', data: { delta: 'tool output' } }), gateway);
    await delivery.observe(event({ stream: 'thinking', data: { delta: 'private reasoning' } }), gateway);
    await delivery.observe(event({ deliveryEvent: 'session.tool', data: { delta: 'tool event' } }), gateway);

    expect(gateway.request).not.toHaveBeenCalledWith('send', expect.anything());
  });

  it('retires the run on its native lifecycle terminal', async () => {
    const gateway = client({ [parentKey]: parent, [childKey]: child });
    const delivery = new SubagentProgressGatewayDelivery();

    await delivery.observe(event(), gateway);
    await delivery.observe(event({
      stream: 'lifecycle',
      data: { phase: 'end' },
      agentSeq: 2,
    }), gateway);
    await delivery.observe(event({ agentSeq: 1 }), gateway);

    expect(gateway.request.mock.calls.filter(([method]) => method === 'send')).toHaveLength(1);
  });

  it('revalidates the child row when the same child key receives a new session incarnation', async () => {
    const gateway = client({ [parentKey]: parent, [childKey]: child });
    const delivery = new SubagentProgressGatewayDelivery();

    await delivery.observe(event(), gateway);
    await delivery.observe(event({ sessionId: 'replacement-session', runId: 'run-2' }), gateway);

    expect(gateway.request.mock.calls.filter(([method]) => method === 'send')).toHaveLength(1);
  });

  it('requires exact parent and child session identities', async () => {
    const gateway = client({ [parentKey]: parent, [childKey]: child });
    const delivery = new SubagentProgressGatewayDelivery();

    await delivery.observe(event({ spawnedBy: 'other-parent' }), gateway);
    await delivery.observe(event({ sessionId: 'other-child-incarnation' }), gateway);

    expect(gateway.request).not.toHaveBeenCalledWith('send', expect.anything());
  });

  it('routes a group conversation from the native chat type', async () => {
    const gateway = client({
      [parentKey]: { ...parent, peerKind: undefined, chatType: 'group' },
      [childKey]: child,
    });
    const delivery = new SubagentProgressGatewayDelivery();

    await delivery.observe(event(), gateway);

    expect(gateway.request).toHaveBeenCalledWith('send', expect.objectContaining({
      channel: 'openclaw-weixin',
      accountId: 'wx-account-1',
      to: 'peer-1',
    }));
  });

  it('routes a direct conversation from the canonical route target', async () => {
    const gateway = client({
      [parentKey]: {
        ...parent,
        peerKind: undefined,
        route: { channel: 'openclaw-weixin', target: { to: 'peer-1', chatType: 'direct' } },
      },
      [childKey]: child,
    });
    const delivery = new SubagentProgressGatewayDelivery();

    await delivery.observe(event(), gateway);

    expect(gateway.request).toHaveBeenCalledWith('send', expect.objectContaining({ to: 'peer-1' }));
  });

  it('rejects a receipt without a message id', async () => {
    const gateway = client(
      { [parentKey]: parent, [childKey]: child },
      { runId: 'run-1', channel: 'openclaw-weixin' },
    );
    const delivery = new SubagentProgressGatewayDelivery();

    await expect(delivery.observe(event(), gateway)).rejects.toThrow('no message ID');

    expect(gateway.request.mock.calls.filter(([method]) => method === 'send')).toHaveLength(1);
  });

  it('rejects a receipt reported for another channel', async () => {
    const gateway = client(
      { [parentKey]: parent, [childKey]: child },
      { runId: 'run-1', messageId: 'wx-message-1', channel: 'telegram' },
    );
    const delivery = new SubagentProgressGatewayDelivery();

    await expect(delivery.observe(event(), gateway)).rejects.toThrow('different channel');

    expect(gateway.request.mock.calls.filter(([method]) => method === 'send')).toHaveLength(1);
  });

  it('sends each ordered child delta once with a distinct idempotency key', async () => {
    const gateway = client({ [parentKey]: parent, [childKey]: child });
    const delivery = new SubagentProgressGatewayDelivery();

    await delivery.observe(event({ agentSeq: 1 }), gateway);
    await delivery.observe(event({ agentSeq: 2, data: { delta: '继续检索' } }), gateway);
    await delivery.observe(event({ agentSeq: 2, data: { delta: '继续检索' } }), gateway);

    const sends = gateway.request.mock.calls.filter(([method]) => method === 'send');
    expect(sends).toHaveLength(2);
    const keys = sends.map(([, params]) => (params as { idempotencyKey: string }).idempotencyKey);
    expect(new Set(keys).size).toBe(2);
  });

  it('retries the same admitted envelope after a transport failure', async () => {
    const request = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'sessions.describe') {
        const key = (params as { key: string }).key;
        return { session: key === parentKey ? parent : child };
      }
      if (method === 'send') {
        if (request.mock.calls.filter(([name]) => name === 'send').length === 1) {
          throw new Error('gateway offline');
        }
        return { runId: 'run-1', messageId: 'wx-message-1', channel: 'openclaw-weixin' };
      }
      throw new Error('unexpected method: ' + method);
    });
    const gateway = { request } as unknown as GatewayClientLike & { request: ReturnType<typeof vi.fn> };
    const delivery = new SubagentProgressGatewayDelivery();

    await expect(delivery.observe(event(), gateway)).rejects.toThrow('gateway offline');
    await expect(delivery.observe(event(), gateway)).resolves.toBeUndefined();

    const sends = gateway.request.mock.calls.filter(([method]) => method === 'send');
    expect(sends).toHaveLength(2);
    expect((sends[0][1] as { idempotencyKey: string }).idempotencyKey)
      .toBe((sends[1][1] as { idempotencyKey: string }).idempotencyKey);
  });
});
