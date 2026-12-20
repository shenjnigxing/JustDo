import { describe, expect, it } from 'vitest';

import { createSubagentProgressGate, type SubagentProgressInput } from './subagentProgress';

const event = (overrides: Partial<SubagentProgressInput> = {}): SubagentProgressInput => ({
  parentSessionKey: 'agent:main:weixin:peer-1',
  childSessionKey: 'agent:main:subagent:task-1',
  childSessionId: 'child-session-1',
  runId: 'run-1',
  sequence: 1,
  kind: 'commentary',
  agentLabel: 'Researcher',
  text: '正在检索资料',
  ...overrides,
});

describe('createSubagentProgressGate', () => {
  it('binds progress to the exact requester and native child identity', () => {
    const gate = createSubagentProgressGate('agent:main:weixin:peer-1');
    expect(gate.accept(event())).toMatchObject({
      parentSessionKey: 'agent:main:weixin:peer-1',
      childSessionKey: 'agent:main:subagent:task-1',
      childSessionId: 'child-session-1',
      runId: 'run-1',
      sequence: 1,
      body: '🤖 [子 Agent · Researcher]\n正在检索资料',
    });
  });

  it('rejects a different parent and a child pretending to be the parent', () => {
    const gate = createSubagentProgressGate('agent:main:weixin:peer-1');
    expect(gate.accept(event({ parentSessionKey: 'agent:main:other-peer' }))).toBeNull();
    expect(gate.accept(event({ childSessionKey: 'agent:main:weixin:peer-1' }))).toBeNull();
  });

  it('rejects duplicate and out-of-order sequence numbers', () => {
    const gate = createSubagentProgressGate('agent:main:weixin:peer-1');
    expect(gate.accept(event({ sequence: 4 }))).not.toBeNull();
    expect(gate.accept(event({ sequence: 4 }))).toBeNull();
    expect(gate.accept(event({ sequence: 3 }))).toBeNull();
    expect(gate.accept(event({ sequence: 5 }))).not.toBeNull();
  });

  it('rejects a replacement child session under the same child key and run', () => {
    const gate = createSubagentProgressGate('agent:main:weixin:peer-1');
    expect(gate.accept(event())).not.toBeNull();
    expect(gate.accept(event({ childSessionId: 'replacement-session' }))).toBeNull();
  });

  it('keeps independent child runs independent', () => {
    const gate = createSubagentProgressGate('agent:main:weixin:peer-1');
    expect(gate.accept(event({ sequence: 9 }))).not.toBeNull();
    expect(gate.accept(event({ runId: 'run-2', sequence: 1 }))).not.toBeNull();
    expect(gate.accept(event({
      childSessionKey: 'agent:main:subagent:task-2',
      sequence: 1,
    }))).not.toBeNull();
  });

  it('rejects invalid sequences, empty messages, and oversized messages', () => {
    const gate = createSubagentProgressGate('agent:main:weixin:peer-1');
    expect(gate.accept(event({ sequence: Number.NaN }))).toBeNull();
    expect(gate.accept(event({ sequence: -1 }))).toBeNull();
    expect(gate.accept(event({ text: '  ' }))).toBeNull();
    expect(gate.accept(event({ text: 'x'.repeat(4_001) }))).toBeNull();
  });

  it('supports explicit run retirement', () => {
    const gate = createSubagentProgressGate('agent:main:weixin:peer-1');
    expect(gate.accept(event({ sequence: 7 }))).not.toBeNull();
    gate.clearRun('agent:main:subagent:task-1', 'run-1');
    expect(gate.accept(event({ sequence: 1 }))).toBeNull();
    expect(gate.accept(event({ runId: 'run-2', sequence: 1 }))).not.toBeNull();
    gate.clear();
    expect(gate.accept(event({ sequence: 1 }))).not.toBeNull();
  });

  it('normalizes the display label without changing message content', () => {
    const gate = createSubagentProgressGate('agent:main:weixin:peer-1');
    expect(gate.accept(event({ agentLabel: '  Agent\nOne  ' }))?.body)
      .toBe('🤖 [子 Agent · Agent One]\n正在检索资料');
  });
});
