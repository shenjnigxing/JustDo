export type WebSessionProviderId = 'deepseek' | 'qwen';

export interface WebSessionProviderInput {
  provider: WebSessionProviderId;
  prompt: string;
  targetId?: string;
  profile?: string;
  timeoutMs?: number;
}

export interface WebSessionProviderResult {
  provider: WebSessionProviderId;
  targetId: string;
  url: string;
  title: string;
  answer: string;
}

export type BrowserCommandRequest = (command: Record<string, unknown>) => Promise<unknown>;
type RecordValue = Record<string, unknown>;
type BrowserTab = { targetId: string; url: string; title: string };
type PageState = { url: string; title: string; bodyText: string; answerText: string; generating: boolean };

const PROVIDERS: Record<WebSessionProviderId, { url: string; hosts: string[] }> = {
  deepseek: { url: 'https://chat.deepseek.com/', hosts: ['chat.deepseek.com'] },
  qwen: { url: 'https://www.qianwen.com/', hosts: ['www.qianwen.com', 'qianwen.com', 'chat.qwen.ai'] },
};
const PAGE_STATE_FN = "() => {\n  const visible = element => {\n    const rect = element.getBoundingClientRect();\n    const style = element.ownerDocument.defaultView?.getComputedStyle(element);\n    return !!style && rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';\n  };\n  const text = element => (element?.innerText || element?.textContent || '').trim();\n  const selectors = ['[data-message-author-role=\"assistant\"]', '.ds-markdown', '.qwen-markdown', '.markdown-body', '[class*=\"markdown\"]'];\n  const candidates = []; const seen = new Set();\n  for (const selector of selectors) for (const element of document.querySelectorAll(selector)) {\n    if (!visible(element) || seen.has(element)) continue; seen.add(element);\n    const value = text(element); if (value) candidates.push(value);\n  }\n  const buttons = [...document.querySelectorAll('button,[role=\"button\"]')].filter(visible).map(element => [element.getAttribute('aria-label') || '', element.getAttribute('title') || '', text(element)].join(' '));\n  const body = text(document.querySelector('main') || document.body);\n  return { url: location.href, title: document.title, bodyText: body.slice(-40000), answerText: candidates.at(-1) || '', generating: buttons.some(value => /stop generating|stop response|停止生成|停止回答|停止思考|取消生成/iu.test(value)) };\n}";
const isRecord = (value: unknown): value is RecordValue =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const readString = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
const unwrap = (value: unknown): RecordValue => {
  if (!isRecord(value)) throw new Error('Browser returned an invalid response.');
  if (value.ok === false) throw new Error(readString(value.error) || 'Browser operation failed.');
  return isRecord(value.result) ? value.result : value;
};
const commandResult = async (request: BrowserCommandRequest, command: Record<string, unknown>) =>
  unwrap(await request(command));
const readTabs = (value: RecordValue): BrowserTab[] =>
  (Array.isArray(value.tabs) ? value.tabs : []).flatMap(item => {
    if (!isRecord(item)) return [];
    const targetId = readString(item.targetId) || readString(item.suggestedTargetId) || readString(item.tabId);
    const url = readString(item.url);
    return targetId && url ? [{ targetId, url, title: readString(item.title) }] : [];
  });
const isProviderUrl = (url: string, provider: WebSessionProviderId): boolean => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && PROVIDERS[provider].hosts.includes(parsed.hostname.toLowerCase());
  } catch { return false; }
};
const readNodes = (snapshot: RecordValue) => {
  const details = isRecord(snapshot.details) ? snapshot.details : snapshot;
  return (Array.isArray(details.nodes) ? details.nodes : []).flatMap(node => {
    if (!isRecord(node)) return [];
    const ref = readString(node.ref);
    const role = readString(node.role).toLowerCase();
    return ref && role ? [{ ref, role, name: readString(node.name) }] : [];
  });
};
const chooseComposer = (nodes: ReturnType<typeof readNodes>) => {
  const candidates = nodes.filter(node => node.role === 'textbox');
  const named = candidates.filter(node => /message|chat|发送|输入|ask|prompt|提问/iu.test(node.name));
  if (named.length) return named.at(-1);
  return candidates.length === 1 ? candidates[0] : undefined;
};
const chooseSendButton = (nodes: ReturnType<typeof readNodes>) =>
  nodes.find(node => node.role === 'button' && /^(send|发送|发送消息|提交|submit)$/iu.test(node.name.trim()));
const readPageState = (value: RecordValue): PageState => {
  let candidate: unknown = value.result ?? value;
  if (typeof candidate === 'string') {
    try { candidate = JSON.parse(candidate); } catch { candidate = null; }
  }
  if (!isRecord(candidate)) throw new Error('Browser page inspection returned an invalid result.');
  return {
    url: readString(candidate.url),
    title: readString(candidate.title),
    bodyText: readString(candidate.bodyText),
    answerText: readString(candidate.answerText),
    generating: candidate.generating === true,
  };
};
const pageTextAfterPrompt = (bodyText: string, prompt: string): string => {
  const index = bodyText.lastIndexOf(prompt);
  return index < 0 ? '' : bodyText.slice(index + prompt.length).replace(/^(?:\\s|发送|停止生成|停止回答)+/u, '').trim();
};
const sleep = async (ms: number, signal?: AbortSignal): Promise<void> => {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
    const abort = () => { clearTimeout(timer); reject(signal?.reason instanceof Error ? signal.reason : new Error('Browser request cancelled.')); };
    signal?.addEventListener('abort', abort, { once: true });
  });
};

export async function executeWebSessionProvider(
  input: WebSessionProviderInput,
  request: BrowserCommandRequest,
  signal?: AbortSignal,
): Promise<WebSessionProviderResult> {
  const prompt = input.prompt.trim();
  if (!prompt || prompt.length > 20_000) throw new Error('Prompt must contain 1–20,000 characters.');
  const timeoutMs = Math.max(10_000, Math.min(120_000, input.timeoutMs ?? 90_000));
  const targetOptions = { ...(input.profile ? { profile: input.profile } : {}), headless: false };
  const status = await commandResult(request, { action: 'status', ...targetOptions });
  if (status.chosenBrowser !== 'electron') {
    throw new Error('Web session providers require the JustDo embedded browser profile; select it in browser settings.');
  }
  const listed = await commandResult(request, { action: 'tabs', ...targetOptions });
  let tabs = readTabs(listed).filter(tab => isProviderUrl(tab.url, input.provider));
  let selected: BrowserTab | undefined;
  if (input.targetId) {
    selected = tabs.find(tab => tab.targetId === input.targetId);
    if (!selected) throw new Error('The selected tab is not an authorized tab for this provider.');
  } else if (tabs.length === 1) selected = tabs[0];
  else if (tabs.length > 1) throw new Error('Multiple provider tabs are open. Select the intended targetId explicitly.');
  else {
    await commandResult(request, { action: 'open', targetUrl: PROVIDERS[input.provider].url, ...targetOptions });
    const refreshed = await commandResult(request, { action: 'tabs', ...targetOptions });
    tabs = readTabs(refreshed).filter(tab => isProviderUrl(tab.url, input.provider));
    if (tabs.length !== 1) throw new Error('The provider page could not be selected unambiguously after opening it.');
    selected = tabs[0];
  }
  if (!selected) throw new Error('No authorized provider tab is available.');
  const targetId = selected.targetId;
  const snapshot = await commandResult(request, {
    action: 'snapshot', targetId, snapshotFormat: 'aria', interactive: true, limit: 500, maxChars: 40_000, ...targetOptions,
  });
  const composer = chooseComposer(readNodes(snapshot));
  if (!composer) {
    const inspected = await commandResult(request, { action: 'act', request: { kind: 'evaluate', targetId, fn: PAGE_STATE_FN, timeoutMs: 5_000 }, ...targetOptions });
    const page = readPageState(inspected);
    if (/sign in|log in|登录|扫码登录|手机号登录/iu.test(page.bodyText))
      throw new Error('Authentication is required. Sign in to the provider in this browser profile, then retry.');
    throw new Error('The provider chat input was not found. The page layout may have changed.');
  }
  const before = await commandResult(request, { action: 'act', request: { kind: 'evaluate', targetId, fn: PAGE_STATE_FN, timeoutMs: 5_000 }, ...targetOptions });
  const beforePage = readPageState(before);
  if (/扫码登录|手机号登录|sign in to continue|log in to continue/iu.test(beforePage.bodyText)) {
    throw new Error('Authentication is required. Sign in to the provider in this browser profile, then retry.');
  }
  const baseline = beforePage.answerText;
  await commandResult(request, {
    action: 'act',
    request: { kind: 'fill', targetId, fields: [{ ref: composer.ref, value: prompt }] },
    ...targetOptions,
  });
  const ready = await commandResult(request, {
    action: 'snapshot', targetId, snapshotFormat: 'aria', interactive: true, limit: 500, maxChars: 40_000, ...targetOptions,
  });
  const sendButton = chooseSendButton(readNodes(ready));
  if (sendButton) {
    await commandResult(request, { action: 'act', request: { kind: 'click', targetId, ref: sendButton.ref, timeoutMs: 10_000 }, ...targetOptions });
  } else {
    const freshComposer = chooseComposer(readNodes(ready));
    if (!freshComposer) throw new Error('The provider composer disappeared before submission.');
    await commandResult(request, { action: 'act', request: { kind: 'press', targetId, ref: freshComposer.ref, key: 'Enter', timeoutMs: 10_000 }, ...targetOptions });
  }

  const deadline = Date.now() + timeoutMs;
  let previous = '';
  let stableCount = 0;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const inspected = await commandResult(request, { action: 'act', request: { kind: 'evaluate', targetId, fn: PAGE_STATE_FN, timeoutMs: 5_000 }, ...targetOptions });
    const page = readPageState(inspected);
    if (!isProviderUrl(page.url, input.provider)) throw new Error('The provider tab navigated away from the authorized site.');
    const afterPrompt = pageTextAfterPrompt(page.bodyText, prompt);
    const candidate = page.answerText && page.answerText !== baseline ? page.answerText : afterPrompt;
    if (candidate && !page.generating && candidate === previous) stableCount += 1;
    else stableCount = 0;
    previous = candidate;
    if (stableCount >= 2) {
      const answer = candidate.trim();
      if (!answer) throw new Error('The provider returned an empty answer.');
      return { provider: input.provider, targetId, url: page.url, title: page.title, answer: answer.slice(0, 30_000) };
    }
    await sleep(700, signal);
  }
  throw new Error('Timed out waiting for a stable provider answer; the submission may have been accepted. Do not resend automatically.');
}
