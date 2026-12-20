import { describe, expect, it, vi } from 'vitest';
import { executeWebSessionProvider } from '../webSessionProvider';

const tab = { targetId: 'tab-1', url: 'https://chat.deepseek.com/', title: 'DeepSeek' };
const qwenTab = { targetId: 'qwen-1', url: 'https://www.qianwen.com/', title: '通义千问' };
const nodes = [
  { ref: 'ax1', role: 'textbox', name: '发送消息' },
  { ref: 'ax2', role: 'button', name: '发送' },
];

const makeRequest = (states: Array<Record<string, unknown>>) => {
  let index = 0;
  return vi.fn(async (command: Record<string, unknown>) => {
    if (command.action === 'status') return { ok: true, chosenBrowser: 'electron' };
    if (command.action === 'tabs') return { ok: true, tabs: [tab] };
    if (command.action === 'snapshot') return { ok: true, details: { nodes } };
    if (command.action === 'act') {
      const nested = command.request as Record<string, unknown>;
      if (nested.kind === 'evaluate') {
        const state = states[Math.min(index, states.length - 1)]!;
        index += 1;
        return { ok: true, result: state };
      }
      return { ok: true, result: { completed: true } };
    }
    throw new Error('unexpected action: ' + command.action);
  });
};

describe('executeWebSessionProvider', () => {
  it('reuses the exact authenticated DeepSeek tab and returns a stable answer', async () => {
    const request = makeRequest([
      { url: tab.url, title: tab.title, bodyText: '', answerText: 'old answer', generating: false },
      { url: tab.url, title: tab.title, bodyText: 'my prompt\nnew answer', answerText: 'new answer', generating: false },
      { url: tab.url, title: tab.title, bodyText: 'my prompt\nnew answer', answerText: 'new answer', generating: false },
      { url: tab.url, title: tab.title, bodyText: 'my prompt\nnew answer', answerText: 'new answer', generating: false },
    ]);
    const result = await executeWebSessionProvider({ provider: 'deepseek', prompt: 'my prompt', timeoutMs: 10_000 }, request);
    expect(result.status).toBe('completed');
    expect(result.status === 'completed' && result.answer).toBe('new answer');
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ action: 'tabs' }));
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      action: 'act',
      request: expect.objectContaining({ kind: 'fill', targetId: 'tab-1' }),
    }));
  });

  it('binds Qwen to its own page contract and does not reuse DeepSeek tabs', async () => {
    const request = vi.fn(async (command: Record<string, unknown>) => {
      if (command.action === 'status') return { ok: true, chosenBrowser: 'electron' };
      if (command.action === 'tabs') return { ok: true, tabs: [tab] };
      if (command.action === 'open') return { ok: true, result: { opened: true } };
      throw new Error('unexpected action');
    });
    const result = await executeWebSessionProvider({ provider: 'qwen', prompt: 'test' }, request);
    expect(result.status).toBe('ambiguous-target');
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      action: 'open',
      targetUrl: 'https://www.qianwen.com/',
    }));
  });

  it('runs the Qwen adapter against an authenticated Qwen tab', async () => {
    const request = vi.fn(async (command: Record<string, unknown>) => {
      if (command.action === 'status') return { ok: true, chosenBrowser: 'electron' };
      if (command.action === 'tabs') return { ok: true, tabs: [qwenTab] };
      if (command.action === 'snapshot') return { ok: true, details: { nodes } };
      if (command.action === 'act') {
        const nested = command.request as Record<string, unknown>;
        if (nested.kind === 'evaluate') {
          return { ok: true, result: { url: qwenTab.url, title: qwenTab.title, bodyText: 'my prompt\nanswer', answerText: 'answer', generating: false } };
        }
        return { ok: true, result: { completed: true } };
      }
      throw new Error('unexpected action');
    });
    const result = await executeWebSessionProvider({ provider: 'qwen', prompt: 'my prompt', targetId: 'qwen-1', timeoutMs: 10_000 }, request);
    expect(result.status).toBe('completed');
    expect(result.status === 'completed' && result.targetId).toBe('qwen-1');
  });

  it('does not mistake a generic login textbox for a chat composer', async () => {
    const request = vi.fn(async (command: Record<string, unknown>) => {
      if (command.action === 'status') return { ok: true, chosenBrowser: 'electron' };
      if (command.action === 'tabs') return { ok: true, tabs: [tab] };
      if (command.action === 'snapshot') return { ok: true, details: { nodes: [{ ref: 'ax-login', role: 'textbox', name: '手机号' }] } };
      if (command.action === 'act') return { ok: true, result: { url: tab.url, title: tab.title, bodyText: '请扫码登录后继续', answerText: '', generating: false } };
      throw new Error('unexpected action');
    });
    const result = await executeWebSessionProvider({ provider: 'deepseek', prompt: 'do not type into login' }, request);
    expect(result.status).toBe('authentication-required');
    expect(request).not.toHaveBeenCalledWith(expect.objectContaining({
      action: 'act', request: expect.objectContaining({ kind: 'fill' }),
    }));
  });

  it('rejects ambiguous tabs instead of choosing the wrong conversation', async () => {
    const request = vi.fn(async (command: Record<string, unknown>) => command.action === 'status'
      ? { ok: true, chosenBrowser: 'electron' }
      : { ok: true, tabs: [tab, { ...tab, targetId: 'tab-2' }] });
    const result = await executeWebSessionProvider({ provider: 'deepseek', prompt: 'test' }, request);
    expect(result.status).toBe('ambiguous-target');
  });

  it('requires an explicit matching target when multiple tabs exist', async () => {
    const request = vi.fn(async (command: Record<string, unknown>) => {
      if (command.action === 'status') return { ok: true, chosenBrowser: 'electron' };
      if (command.action === 'tabs') return { ok: true, tabs: [tab, { ...tab, targetId: 'tab-2' }] };
      if (command.action === 'snapshot') return { ok: true, details: { nodes } };
      if (command.action === 'act') {
        const nested = command.request as Record<string, unknown>;
        if (nested.kind === 'evaluate') return { ok: true, result: { url: tab.url, title: tab.title, bodyText: 'my prompt\nanswer', answerText: 'answer', generating: false } };
        return { ok: true, result: { completed: true } };
      }
      throw new Error('unexpected action');
    });
    const result = await executeWebSessionProvider({ provider: 'deepseek', prompt: 'my prompt', targetId: 'tab-1', timeoutMs: 10_000 }, request);
    expect(result.status === 'completed' && result.targetId).toBe('tab-1');
  });

  it('refuses to run in Chrome or another non-embedded browser session', async () => {
    const request = vi.fn(async () => ({ ok: true, chosenBrowser: 'chrome' }));
    await expect(executeWebSessionProvider({ provider: 'deepseek', prompt: 'test' }, request))
      .rejects.toThrow('require the JustDo embedded browser profile');
  });

  it('does not use non-HTTPS or foreign provider tabs', async () => {
    const request = vi.fn(async (command: Record<string, unknown>) => command.action === 'status'
      ? { ok: true, chosenBrowser: 'electron' }
      : { ok: true, tabs: [{ ...tab, url: 'http://chat.deepseek.com/' }] });
    const result = await executeWebSessionProvider({ provider: 'deepseek', prompt: 'test' }, request);
    expect(result.status).toBe('ambiguous-target');
  });

  it('reports a timeout without pretending the answer completed', async () => {
    vi.useFakeTimers();
    try {
      const request = vi.fn(async (command: Record<string, unknown>) => {
        if (command.action === 'status') return { ok: true, chosenBrowser: 'electron' };
        if (command.action === 'tabs') return { ok: true, tabs: [tab] };
        if (command.action === 'snapshot') return { ok: true, details: { nodes } };
        if (command.action === 'act') {
          const nested = command.request as Record<string, unknown>;
          if (nested.kind === 'evaluate') {
            return { ok: true, result: { url: tab.url, title: tab.title, bodyText: 'my prompt', answerText: '', generating: true } };
          }
          return { ok: true, result: { completed: true } };
        }
        throw new Error('unexpected action');
      });
      const pending = executeWebSessionProvider({ provider: 'deepseek', prompt: 'my prompt', timeoutMs: 10_000 }, request);
      await vi.advanceTimersByTimeAsync(11_000);
      const result = await pending;
      expect(result.status).toBe('timeout');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a cancelled request instead of a successful answer', async () => {
    const controller = new AbortController();
    const request = vi.fn(async (command: Record<string, unknown>) => {
      if (command.action === 'status') return { ok: true, chosenBrowser: 'electron' };
      if (command.action === 'tabs') return { ok: true, tabs: [tab] };
      if (command.action === 'snapshot') return { ok: true, details: { nodes } };
      if (command.action === 'act') {
        const nested = command.request as Record<string, unknown>;
        if (nested.kind === 'evaluate') {
          controller.abort();
          return { ok: true, result: { url: tab.url, title: tab.title, bodyText: 'my prompt', answerText: '', generating: true } };
        }
        return { ok: true, result: { completed: true } };
      }
      throw new Error('unexpected action');
    });
    const result = await executeWebSessionProvider({ provider: 'deepseek', prompt: 'my prompt', timeoutMs: 10_000 }, request, controller.signal);
    expect(result.status).toBe('cancelled');
  });

  it('classifies a rate limited provider page', async () => {
    const request = vi.fn(async (command: Record<string, unknown>) => {
      if (command.action === 'status') return { ok: true, chosenBrowser: 'electron' };
      if (command.action === 'tabs') return { ok: true, tabs: [tab] };
      if (command.action === 'snapshot') return { ok: true, details: { nodes } };
      if (command.action === 'act') {
        const nested = command.request as Record<string, unknown>;
        if (nested.kind === 'evaluate') {
          return { ok: true, result: { url: tab.url, title: tab.title, bodyText: '请求过于频繁，请稍后再试', answerText: '', generating: false } };
        }
        return { ok: true, result: { completed: true } };
      }
      throw new Error('unexpected action');
    });
    const result = await executeWebSessionProvider({ provider: 'deepseek', prompt: 'my prompt', timeoutMs: 10_000 }, request);
    expect(result.status).toBe('rate-limited');
  });

  it('fails closed when the provider tab leaves the authorized site', async () => {
    const request = vi.fn(async (command: Record<string, unknown>) => {
      if (command.action === 'status') return { ok: true, chosenBrowser: 'electron' };
      if (command.action === 'tabs') return { ok: true, tabs: [tab] };
      if (command.action === 'snapshot') return { ok: true, details: { nodes } };
      if (command.action === 'act') {
        const nested = command.request as Record<string, unknown>;
        if (nested.kind === 'evaluate') {
          return { ok: true, result: { url: 'https://example.com/', title: 'Other', bodyText: 'other page', answerText: 'other answer', generating: false } };
        }
        return { ok: true, result: { completed: true } };
      }
      throw new Error('unexpected action');
    });
    const result = await executeWebSessionProvider({ provider: 'deepseek', prompt: 'my prompt', timeoutMs: 10_000 }, request);
    expect(result.status).toBe('unsupported-page');
  });
});
