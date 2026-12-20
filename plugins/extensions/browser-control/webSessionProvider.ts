export type WebSessionProviderId = 'deepseek' | 'qwen';

export type WebSessionProviderStatus =
  | 'completed'
  | 'authentication-required'
  | 'rate-limited'
  | 'site-error'
  | 'timeout'
  | 'cancelled'
  | 'ambiguous-output'
  | 'unsupported-page'
  | 'ambiguous-target';

export interface WebSessionProviderInput {
  provider: WebSessionProviderId;
  prompt: string;
  targetId?: string;
  profile?: string;
  timeoutMs?: number;
}

export interface WebSessionProviderCompleted {
  status: 'completed';
  provider: WebSessionProviderId;
  targetId: string;
  url: string;
  title: string;
  answer: string;
}

export interface WebSessionProviderFailure {
  status: Exclude<WebSessionProviderStatus, 'completed'>;
  provider: WebSessionProviderId;
  message: string;
  targetId?: string;
  url?: string;
  title?: string;
}

export type WebSessionProviderResult = WebSessionProviderCompleted | WebSessionProviderFailure;

export type BrowserCommandRequest = (command: Record<string, unknown>) => Promise<unknown>;
type RecordValue = Record<string, unknown>;
type BrowserTab = { targetId: string; url: string; title: string };
type PageState = { url: string; title: string; bodyText: string; answerText: string; generating: boolean };

/**
 * One site adapter owns exactly one page contract. Selectors and page
 * phrases stay inside the adapter so a layout change fails closed for that
 * site only, and so DeepSeek and Qwen never share assumptions.
 */
type SiteAdapter = {
  id: WebSessionProviderId;
  url: string;
  hosts: string[];
  answerSelectors: string[];
  composerPatterns: RegExp;
  sendButtonPatterns: RegExp;
  generatingPatterns: RegExp;
  authenticationPatterns: RegExp;
  rateLimitPatterns: RegExp;
  siteErrorPatterns: RegExp;
};

const DEEPSEEK: SiteAdapter = {
  id: 'deepseek',
  url: 'https://chat.deepseek.com/',
  hosts: ['chat.deepseek.com'],
  answerSelectors: [
    '[data-message-author-role="assistant"]',
    '.ds-markdown',
    '.fbb737a4',
  ],
  composerPatterns: /message|chat|发送|输入|ask|prompt|提问|deepseek/iu,
  sendButtonPatterns: /^(send|发送|发送消息|提交|submit)(?:$|[\s(])/iu,
  generatingPatterns: /stop generating|stop response|停止生成|停止回答|停止思考|取消生成/iu,
  authenticationPatterns: /扫码登录|手机号登录|sign in to continue|log in to continue|请先登录/iu,
  rateLimitPatterns: /请求过于频繁|too many requests|rate limit|稍后再试/iu,
  siteErrorPatterns: /服务异常|系统繁忙|服务开小差|something went wrong/iu,
};

const QWEN: SiteAdapter = {
  id: 'qwen',
  url: 'https://www.qianwen.com/',
  hosts: ['www.qianwen.com', 'qianwen.com', 'chat.qwen.ai'],
  answerSelectors: [
    '[data-message-author-role="assistant"]',
    '.qwen-markdown',
    '.qk-markdown',
  ],
  composerPatterns: /message|chat|发送|输入|ask|prompt|提问|千问|qwen/iu,
  sendButtonPatterns: /^(send|发送|发送消息|提交|submit)(?:$|[\s(])/iu,
  generatingPatterns: /stop generating|stop response|停止生成|停止回答|停止思考|取消生成/iu,
  authenticationPatterns: /扫码登录|手机号登录|sign in to continue|log in to continue|请先登录/iu,
  rateLimitPatterns: /请求过于频繁|too many requests|rate limit|稍后再试/iu,
  siteErrorPatterns: /服务异常|系统繁忙|服务开小差|something went wrong/iu,
};

const PROVIDERS: Record<WebSessionProviderId, SiteAdapter> = {
  deepseek: DEEPSEEK,
  qwen: QWEN,
};

const LOGIN_FIELD_PATTERNS = /手机号|phone|login|sign in|登录|验证码|验证码|扫码/iu;

const buildPageStateFn = (adapter: SiteAdapter): string =>
  `() => {
  const visible = element => {
    const rect = element.getBoundingClientRect();
    const style = element.ownerDocument.defaultView?.getComputedStyle(element);
    return !!style && rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
  };
  const text = element => (element?.innerText || element?.textContent || '').trim();
  const selectors = ${JSON.stringify(adapter.answerSelectors)};
  const candidates = []; const seen = new Set();
  for (const selector of selectors) for (const element of document.querySelectorAll(selector)) {
    if (!visible(element) || seen.has(element)) continue; seen.add(element);
    const value = text(element); if (value) candidates.push(value);
  }
  const buttons = [...document.querySelectorAll('button,[role="button"]')].filter(visible).map(element => [element.getAttribute('aria-label') || '', element.getAttribute('title') || '', text(element)].join(' '));
  const body = text(document.querySelector('main') || document.body);
  return { url: location.href, title: document.title, bodyText: body.slice(-40000), answerText: candidates.at(-1) || '', generating: buttons.some(value => new RegExp(${JSON.stringify(adapter.generatingPatterns.source)}, 'iu').test(value)) };
}`;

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

const isProviderUrl = (url: string, adapter: SiteAdapter): boolean => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && adapter.hosts.includes(parsed.hostname.toLowerCase());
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

const chooseComposer = (nodes: ReturnType<typeof readNodes>, adapter: SiteAdapter) => {
  const candidates = nodes.filter(node => node.role === 'textbox' && !LOGIN_FIELD_PATTERNS.test(node.name));
  const named = candidates.filter(node => adapter.composerPatterns.test(node.name));
  return named.at(-1);
};

const chooseSendButton = (nodes: ReturnType<typeof readNodes>, adapter: SiteAdapter) =>
  nodes.find(node => node.role === 'button' && adapter.sendButtonPatterns.test(node.name.trim()));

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
  return index < 0 ? '' : bodyText.slice(index + prompt.length).replace(/^(?:\s|发送|停止生成|停止回答)+/u, '').trim();
};

const sleep = async (ms: number, signal?: AbortSignal): Promise<void> => {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
    const abort = () => { clearTimeout(timer); reject(signal?.reason instanceof Error ? signal.reason : new Error('Browser request cancelled.')); };
    signal?.addEventListener('abort', abort, { once: true });
  });
};

const failure = (
  adapter: SiteAdapter,
  status: Exclude<WebSessionProviderStatus, 'completed'>,
  message: string,
  extra: { targetId?: string; url?: string; title?: string } = {},
): WebSessionProviderFailure => ({ status, provider: adapter.id, message, ...extra });

/**
 * Runs one provider request against an already signed-in page.
 *
 * The adapter never chooses an unrelated tab, never exports credentials and
 * never converts an unknown page state into an empty successful answer. Every
 * non-completed path returns a classified result instead of a guess.
 */
export async function executeWebSessionProvider(
  input: WebSessionProviderInput,
  request: BrowserCommandRequest,
  signal?: AbortSignal,
): Promise<WebSessionProviderResult> {
  const adapter = PROVIDERS[input.provider];
  const prompt = input.prompt.trim();
  if (!prompt || prompt.length > 20_000) throw new Error('Prompt must contain 1–20,000 characters.');
  const timeoutMs = Math.max(10_000, Math.min(120_000, input.timeoutMs ?? 90_000));
  const targetOptions = { ...(input.profile ? { profile: input.profile } : {}), headless: false };
  const status = await commandResult(request, { action: 'status', ...targetOptions });
  if (status.chosenBrowser !== 'electron') {
    throw new Error('Web session providers require the JustDo embedded browser profile; select it in browser settings.');
  }
  const listed = await commandResult(request, { action: 'tabs', ...targetOptions });
  let tabs = readTabs(listed).filter(tab => isProviderUrl(tab.url, adapter));
  let selected: BrowserTab | undefined;
  if (input.targetId) {
    selected = tabs.find(tab => tab.targetId === input.targetId);
    if (!selected) {
      return failure(adapter, 'ambiguous-target', 'The selected tab is not an authorized tab for this provider.');
    }
  } else if (tabs.length === 1) selected = tabs[0];
  else if (tabs.length > 1) {
    return failure(adapter, 'ambiguous-target', 'Multiple provider tabs are open. Select the intended targetId explicitly.');
  } else {
    await commandResult(request, { action: 'open', targetUrl: adapter.url, ...targetOptions });
    const refreshed = await commandResult(request, { action: 'tabs', ...targetOptions });
    tabs = readTabs(refreshed).filter(tab => isProviderUrl(tab.url, adapter));
    if (tabs.length !== 1) {
      return failure(adapter, 'ambiguous-target', 'The provider page could not be selected unambiguously after opening it.');
    }
    selected = tabs[0];
  }
  if (!selected) return failure(adapter, 'ambiguous-target', 'No authorized provider tab is available.');
  const targetId = selected.targetId;
  const snapshot = await commandResult(request, {
    action: 'snapshot', targetId, snapshotFormat: 'aria', interactive: true, limit: 500, maxChars: 40_000, ...targetOptions,
  });
  const composer = chooseComposer(readNodes(snapshot), adapter);
  if (!composer) {
    const inspected = await commandResult(request, {
      action: 'act', request: { kind: 'evaluate', targetId, fn: buildPageStateFn(adapter), timeoutMs: 5_000 }, ...targetOptions,
    });
    const page = readPageState(inspected);
    if (adapter.authenticationPatterns.test(page.bodyText)) {
      return failure(adapter, 'authentication-required',
        'Authentication is required. Sign in to the provider in this browser profile, then retry.',
        { targetId, url: page.url, title: page.title });
    }
    return failure(adapter, 'unsupported-page',
      'The provider chat input was not found. The page layout may have changed.',
      { targetId, url: page.url, title: page.title });
  }
  const before = await commandResult(request, {
    action: 'act', request: { kind: 'evaluate', targetId, fn: buildPageStateFn(adapter), timeoutMs: 5_000 }, ...targetOptions,
  });
  const beforePage = readPageState(before);
  if (adapter.authenticationPatterns.test(beforePage.bodyText)) {
    return failure(adapter, 'authentication-required',
      'Authentication is required. Sign in to the provider in this browser profile, then retry.',
      { targetId, url: beforePage.url, title: beforePage.title });
  }
  if (adapter.rateLimitPatterns.test(beforePage.bodyText)) {
    return failure(adapter, 'rate-limited', 'The provider is rate limiting this profile. Retry later.',
      { targetId, url: beforePage.url, title: beforePage.title });
  }
  if (adapter.siteErrorPatterns.test(beforePage.bodyText)) {
    return failure(adapter, 'site-error', 'The provider page reports a service error.',
      { targetId, url: beforePage.url, title: beforePage.title });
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
  const sendButton = chooseSendButton(readNodes(ready), adapter);
  if (sendButton) {
    await commandResult(request, { action: 'act', request: { kind: 'click', targetId, ref: sendButton.ref, timeoutMs: 10_000 }, ...targetOptions });
  } else {
    const freshComposer = chooseComposer(readNodes(ready), adapter);
    if (!freshComposer) {
      return failure(adapter, 'unsupported-page', 'The provider composer disappeared before submission.', { targetId });
    }
    await commandResult(request, { action: 'act', request: { kind: 'press', targetId, ref: freshComposer.ref, key: 'Enter', timeoutMs: 10_000 }, ...targetOptions });
  }

  const deadline = Date.now() + timeoutMs;
  let previous = '';
  let stableCount = 0;
  while (Date.now() < deadline) {
    if (signal?.aborted) {
      return failure(adapter, 'cancelled', 'The provider request was cancelled before the answer settled.', { targetId });
    }
    const inspected = await commandResult(request, {
      action: 'act', request: { kind: 'evaluate', targetId, fn: buildPageStateFn(adapter), timeoutMs: 5_000 }, ...targetOptions,
    });
    const page = readPageState(inspected);
    if (!isProviderUrl(page.url, adapter)) {
      return failure(adapter, 'unsupported-page', 'The provider tab navigated away from the authorized site.',
        { targetId, url: page.url, title: page.title });
    }
    if (adapter.authenticationPatterns.test(page.bodyText)) {
      return failure(adapter, 'authentication-required', 'The provider session expired. Sign in again, then retry.',
        { targetId, url: page.url, title: page.title });
    }
    if (adapter.rateLimitPatterns.test(page.bodyText)) {
      return failure(adapter, 'rate-limited', 'The provider is rate limiting this profile. Retry later.',
        { targetId, url: page.url, title: page.title });
    }
    if (adapter.siteErrorPatterns.test(page.bodyText)) {
      return failure(adapter, 'site-error', 'The provider page reports a service error.',
        { targetId, url: page.url, title: page.title });
    }
    const afterPrompt = pageTextAfterPrompt(page.bodyText, prompt);
    const candidate = page.answerText && page.answerText !== baseline ? page.answerText : afterPrompt;
    if (candidate && !page.generating && candidate === previous) stableCount += 1;
    else stableCount = 0;
    previous = candidate;
    if (stableCount >= 2) {
      const answer = candidate.trim();
      if (!answer) {
        return failure(adapter, 'ambiguous-output', 'The provider produced an empty answer for this request.',
          { targetId, url: page.url, title: page.title });
      }
      return {
        status: 'completed',
        provider: adapter.id,
        targetId,
        url: page.url,
        title: page.title,
        answer: answer.slice(0, 30_000),
      };
    }
    try {
      await sleep(700, signal);
    } catch (error) {
      if (signal?.aborted) {
        return failure(adapter, 'cancelled', 'The provider request was cancelled before the answer settled.', { targetId });
      }
      throw error;
    }
  }
  return failure(adapter, 'timeout',
    'Timed out waiting for a stable provider answer; the submission may have been accepted. Do not resend automatically.',
    { targetId });
}
