import { describe, expect, it, vi } from 'vitest';

import {
  createSubagentProgressDispatcher,
  type SubagentProgressInput,
} from './subagentProgressDispatcher';

const route = {
  parentSessionKey: 'agent:main:weixin:peer-1',
  channelId: 'openclaw-weixin',
  accountId: 'wx-account-1',
  peerId: 'peer-1',
  peerKind: 'direct' as const,
};

const event = (overrides: Partial<SubagentProgressInput> = {}): SubagentProgressInput => ({
  parentSessionKey: route.parentSessionKey,
  childSessionKey: 'agent:main:subagent:task-1',
  childSessionId: 'child-session-1',
  runId: 'run-1',
  sequence: 1,
  kind: 'commentary',
  agentLabel: 'Researcher',
  text: '正在检索资料',
  ...overrides,
});

describe('createSubagentProgressDispatcher', () => {
  it('sends to the immutable inbound route and records the receipt', async () => {
    const send = vi.fn(async () => ({ messageId: 'wx-msg-1', deliveredAt: 123 }));
    const dispatcher = createSubagentProgressDispatcher(route, send);

    await expect(dispatcher.dispatch(event())).resolves.toEqual({
      status: 'sent',
      receipt: { messageId: 'wx-msg-1', deliveredAt: 123 },
    });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      idempotencyKey: expect.any(String),
      channelId: 'openclaw-weixin',
      accountId: 'wx-account-1',
      peerId: 'peer-1',
      peerKind: 'direct',
      body: '🤖 [子 Agent · Researcher]\n正在检索资料',
    }));
  });

  it('rejects a mismatched parent and never redirects to another peer', async () => {
    const send = vi.fn(async () => ({ messageId: 'm1', deliveredAt: 1 }));
    const dispatcher = createSubagentProgressDispatcher(route, send);

    await expect(dispatcher.dispatch(event({
      parentSessionKey: 'agent:main:weixin:other-peer',
    }))).resolves.toEqual({ status: 'rejected' });
    expect(send).not.toHaveBeenCalled();
  });

  it('deduplicates delivered and concurrent events', async () => {
    let resolveSend!: (receipt: { messageId: string; deliveredAt: number }) => void;
    const send = vi.fn(() => new Promise<{ messageId: string; deliveredAt: number }>(resolve => {
      resolveSend = resolve;
    }));
    const dispatcher = createSubagentProgressDispatcher(route, send);

    const first = dispatcher.dispatch(event());
    await expect(dispatcher.dispatch(event())).resolves.toEqual({ status: 'duplicate' });
    resolveSend({ messageId: 'm1', deliveredAt: 1 });
    await expect(first).resolves.toMatchObject({ status: 'sent' });
    await expect(dispatcher.dispatch(event())).resolves.toEqual({ status: 'duplicate' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('retries the same admitted envelope after a transport failure', async () => {
    const send = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ messageId: 'm2', deliveredAt: 2 });
    const dispatcher = createSubagentProgressDispatcher(route, send);

    await expect(dispatcher.dispatch(event())).rejects.toThrow('offline');
    await expect(dispatcher.dispatch(event())).resolves.toMatchObject({ status: 'sent' });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0]).toEqual(send.mock.calls[1][0]);
  });

  it('rejects incomplete route data before transport is called', async () => {
    const send = vi.fn(async () => ({ messageId: 'm1', deliveredAt: 1 }));
    const dispatcher = createSubagentProgressDispatcher({ ...route, accountId: ' ' }, send);

    await expect(dispatcher.dispatch(event())).resolves.toEqual({ status: 'rejected' });
    expect(send).not.toHaveBeenCalled();
  });

  it('does not retry a retired run', async () => {
    const send = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ messageId: 'm2', deliveredAt: 2 });
    const dispatcher = createSubagentProgressDispatcher(route, send);

    await expect(dispatcher.dispatch(event())).rejects.toThrow('offline');
    dispatcher.clearRun('agent:main:subagent:task-1', 'run-1');
    await expect(dispatcher.dispatch(event())).resolves.toEqual({ status: 'rejected' });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
