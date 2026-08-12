// Chromium `BrowserDriver` implementation. Wraps `chrome.debugger.*`
// so each tool implementation can think in terms of typed `send<T>`
// calls and a single attach-once-per-tab cache.
//
// Lifecycle notes:
// * `chrome.debugger.attach()` will fail with "Another debugger is
//   already attached" if invoked twice for the same tab — we track
//   attachments in `attachedTabs` to coalesce. The CDP protocol
//   version pinned here ("1.3") matches what intern uses and what
//   Playwright targets for stable Chrome / Edge / Brave.
// * Closing a tab implicitly detaches; we do not race-clean here.
//   Higher-level code calls `detach()` explicitly when a session
//   stops to keep the "Agent controlling — DevTools" infobar visible
//   only while we actually need it.
// * MV3 service workers can be evicted mid-call. The wrapper
//   propagates `chrome.runtime.lastError` as a thrown Error so
//   callers can decide whether to retry vs. surface an `cdp_failed`.
// * Native JS dialogs (`alert` / `confirm` / `prompt` / `beforeunload`)
//   block CDP until dismissed. We listen for `Page.javascriptDialogOpening`,
//   record the payload for tool results, and auto-accept so automation
//   can continue.

import type {
  ConsoleEntry,
  ConsoleEntryKind,
  ConsoleResult,
  ConsoleStackFrame,
  JavaScriptDialogInfo,
  JavaScriptDialogType,
  NetworkEntry,
  NetworkEntryKind,
  NetworkResult,
  WsFrameEntry,
  WsFramesResult,
} from "@/transport/types";

/**
 * Minimal slice of `chrome.debugger` the rest of the extension
 * depends on. Stays as an explicit interface so vitest can inject a
 * fake without monkey-patching the real `chrome` global.
 */
export interface CdpDebuggerApi {
  attach(target: chrome.debugger.Debuggee, requiredVersion: string): Promise<void>;
  detach(target: chrome.debugger.Debuggee): Promise<void>;
  sendCommand(
    target: chrome.debugger.Debuggee,
    method: string,
    commandParams?: object,
  ): Promise<unknown>;
  /**
   * Fires for every CDP event (`Page.lifecycleEvent`, `DOM.documentUpdated`,
   * …). The first callback argument is the source debuggee; the second
   * is the CDP method name; the third is the payload.
   */
  onEvent: chrome.events.Event<
    (source: chrome.debugger.Debuggee, method: string, params: unknown) => void
  >;
  /**
   * Fires when Chrome unilaterally detaches us — most commonly because
   * the tab navigated to a chrome:// URL or the user clicked
   * "Cancel debugging" on the system infobar.
   */
  onDetach: chrome.events.Event<(source: chrome.debugger.Debuggee, reason: string) => void>;
}

/**
 * Production-backed [`CdpDebuggerApi`]. `onEvent` / `onDetach` are
 * exposed as getters so the *module* loads in vitest (where `chrome`
 * is undefined) — the actual property access only fires when a real
 * caller wires the driver in `background.ts`.
 */
export const chromeDebuggerApi: CdpDebuggerApi = {
  attach: (target, version) => chrome.debugger.attach(target, version),
  detach: (target) => chrome.debugger.detach(target),
  sendCommand: (target, method, commandParams) =>
    chrome.debugger.sendCommand(target, method, commandParams),
  get onEvent() {
    return chrome.debugger.onEvent;
  },
  get onDetach() {
    return chrome.debugger.onDetach;
  },
};

export const CDP_PROTOCOL_VERSION = "1.3";

/** Per-tab monotonic sequence returned by [`ChromiumCdp.dialogCursor`]. */
export type DialogCursor = number;

/** CDP `Emulation.setDeviceMetricsOverride` payload. */
export interface DeviceMetricsOverride {
  width: number;
  height: number;
  /** `0` asks Chrome to use the display's native factor. */
  deviceScaleFactor: number;
  mobile: boolean;
}

/** CDP `Emulation.setUserAgentOverride` payload. */
export interface UserAgentOverride {
  userAgent: string;
  acceptLanguage?: string;
  /** CDP `Emulation.UserAgentMetadata` (already camelCase). */
  userAgentMetadata?: Record<string, unknown>;
}

const MAX_DIALOG_BUFFER = 32;
const MAX_DIALOG_FIELD_LENGTH = 4096;
const MAX_CONSOLE_BUFFER = 200;
const MAX_CONSOLE_FIELD_LENGTH = 4096;
const MAX_CONSOLE_STACK_FRAMES = 20;
const MAX_NETWORK_BUFFER = 200;
const MAX_NETWORK_FIELD_LENGTH = 4096;
const MAX_NETWORK_REQUEST_META = 1024;
const MAX_WS_BUFFER = 200;
const MAX_WS_FIELD_LENGTH = 4096;

interface ParsedDialogOpening {
  type: JavaScriptDialogType;
  message: string;
  url?: string;
  defaultPrompt?: string;
  hasBrowserHandler?: boolean;
}

interface ParsedConsoleEntry extends Omit<ConsoleEntry, "sequence"> {}

interface ParsedNetworkEntry extends Omit<NetworkEntry, "sequence"> {}

interface ParsedWsFrameEntry extends Omit<WsFrameEntry, "sequence"> {}

/** Bounded request metadata remembered from `requestWillBeSent`. */
interface NetworkRequestMeta {
  url: string;
  method?: string;
  resourceType?: string;
  truncated: boolean;
}

/**
 * Wrapper around `chrome.debugger` that owns the "attach once per
 * tabId" cache and exposes typed `send<T>()`.
 */
export class ChromiumCdp {
  private readonly api: CdpDebuggerApi;
  private readonly attachedTabs = new Set<number>();
  private readonly attachInFlight = new Map<number, Promise<void>>();
  private readonly tabOwners = new Map<number, Set<string>>();
  private readonly dialogBuffers = new Map<number, JavaScriptDialogInfo[]>();
  private readonly dialogSequences = new Map<number, number>();
  private readonly consoleBuffers = new Map<number, ConsoleEntry[]>();
  private readonly consoleSequences = new Map<number, number>();
  private readonly consoleDomainsEnabledTabs = new Set<number>();
  private readonly networkBuffers = new Map<number, NetworkEntry[]>();
  private readonly networkSequences = new Map<number, number>();
  private readonly networkDomainsEnabledTabs = new Set<number>();
  private readonly networkRequestMeta = new Map<number, Map<string, NetworkRequestMeta>>();
  // WebSocket frame capture
  private readonly wsFrameBuffers = new Map<number, WsFrameEntry[]>();
  private readonly wsFrameSequences = new Map<number, number>();
  private readonly wsDomainsEnabledTabs = new Set<number>();
  // Fetch (request interception)
  private readonly fetchPausedBuffers = new Map<number, FetchPausedRequest[]>();
  private readonly fetchDomainsEnabledTabs = new Set<number>();
  private detachSubscription: { dispose(): void } | null = null;
  private dialogSubscription: { dispose(): void } | null = null;
  private consoleSubscription: { dispose(): void } | null = null;
  private networkSubscription: { dispose(): void } | null = null;
  private wsSubscription: { dispose(): void } | null = null;
  private fetchSubscription: { dispose(): void } | null = null;

  constructor(api: CdpDebuggerApi = chromeDebuggerApi) {
    this.api = api;
    this.bindAutoDetach();
    this.bindDialogHandler();
    this.bindConsoleHandler();
    this.bindNetworkHandler();
    this.bindWsFramesHandler();
  }

  /** Attach to `tabId` if we haven't already in this driver. */
  async ensureAttached(tabId: number): Promise<void> {
    if (this.attachedTabs.has(tabId)) return;
    const existing = this.attachInFlight.get(tabId);
    if (existing) {
      await existing;
      return;
    }
    const attach = (async () => {
      await this.api.attach({ tabId }, CDP_PROTOCOL_VERSION);
      try {
        await this.enablePageDomain(tabId);
        await this.enableConsoleDomains(tabId);
        await this.enableNetworkDomainBestEffort(tabId);
        await this.enableWsDomainBestEffort(tabId);
        this.attachedTabs.add(tabId);
      } catch (err) {
        // A CDP domain enable failed after the raw attach succeeded
        // (e.g. `Page.enable` rejects because the tab just navigated to
        // a chrome:// URL or the Web Store). `attachedTabs` does not yet
        // hold `tabId`, so without rolling back the debugger would stay
        // attached and the next `ensureAttached` would re-attach and hit
        // "Another debugger is already attached" forever — the tab is
        // unusable until the extension is reloaded. Detach directly
        // (`this.detach()` is a no-op here because `attachedTabs` lacks
        // the id) so the next attempt starts from a clean slate.
        await this.api.detach({ tabId }).catch((detachErr) => {
          console.debug("[bsk cdp] rollback detach failed", { tabId, detachErr });
        });
        throw err;
      }
    })()
      .catch((err) => {
        // Chrome surfaces "Another debugger is already attached" when
        // (rare) the user opened DevTools on the same tab. Don't swallow
        // — let the caller decide how to surface it.
        throw normalizeError(err);
      })
      .finally(() => {
        this.attachInFlight.delete(tabId);
      });
    this.attachInFlight.set(tabId, attach);
    await attach;
  }

  /**
   * Send a CDP command and decode the result as `T`. Throws on any
   * `chrome.runtime.lastError`.
   */
  async send<T = unknown>(tabId: number, method: string, params?: object): Promise<T> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    try {
      const result = await this.api.sendCommand({ tabId }, method, params ?? {});
      return result as T;
    } catch (err) {
      throw normalizeError(err);
    }
  }

  /** Return a cursor marking the current dialog sequence for `tabId`. */
  dialogCursor(tabId: number): DialogCursor {
    return this.dialogSequences.get(tabId) ?? 0;
  }

  /** `Emulation.setDeviceMetricsOverride` — pin the tab's viewport metrics. */
  async setDeviceMetricsOverride(tabId: number, metrics: DeviceMetricsOverride): Promise<void> {
    await this.send(tabId, "Emulation.setDeviceMetricsOverride", { ...metrics });
  }

  /** `Emulation.clearDeviceMetricsOverride` — restore native viewport metrics. */
  async clearDeviceMetricsOverride(tabId: number): Promise<void> {
    await this.send(tabId, "Emulation.clearDeviceMetricsOverride", {});
  }

  /** `Emulation.setUserAgentOverride` — an empty `userAgent` restores the real UA. */
  async setUserAgentOverride(tabId: number, override: UserAgentOverride): Promise<void> {
    await this.send(tabId, "Emulation.setUserAgentOverride", { ...override });
  }

  /** `Emulation.setTouchEmulationEnabled`. */
  async setTouchEmulationEnabled(
    tabId: number,
    enabled: boolean,
    maxTouchPoints?: number,
  ): Promise<void> {
    await this.send(tabId, "Emulation.setTouchEmulationEnabled", {
      enabled,
      ...(maxTouchPoints !== undefined ? { maxTouchPoints } : {}),
    });
  }

  /** Dialogs observed on `tabId` with sequence strictly greater than `cursor`. */
  dialogsSince(tabId: number, cursor: DialogCursor): JavaScriptDialogInfo[] {
    const buf = this.dialogBuffers.get(tabId) ?? [];
    return buf.filter((entry) => entry.sequence > cursor);
  }

  /** Ensure CDP domains for console capture are enabled for this tab. */
  async ensureConsoleCapture(tabId: number): Promise<void> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
      return;
    }
    await this.enableConsoleDomains(tabId);
  }

  /** Console entries observed on `tabId`, bounded for agent context safety. */
  consoleEntriesSince(
    tabId: number,
    since: number | undefined,
    limit: number,
    maxTextChars: number,
    includeStack: boolean,
  ): ConsoleResult {
    const buf = this.consoleBuffers.get(tabId) ?? [];
    const { entries, nextSince, truncated } = readBufferedEntries(
      buf,
      this.consoleSequences.get(tabId) ?? 0,
      since,
      limit,
      (entry) => projectConsoleEntry(entry, maxTextChars, includeStack),
    );
    return {
      tab_id: tabId,
      entries,
      next_since: nextSince,
      truncated,
    };
  }

  /** Ensure CDP domains for network capture are enabled for this tab. */
  async ensureNetworkCapture(tabId: number): Promise<void> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    await this.enableNetworkDomain(tabId);
  }

  /** Network entries observed on `tabId`, bounded for agent context safety. */
  networkEntriesSince(
    tabId: number,
    since: number | undefined,
    limit: number,
    maxTextChars: number,
  ): NetworkResult {
    const buf = this.networkBuffers.get(tabId) ?? [];
    const { entries, nextSince, truncated } = readBufferedEntries(
      buf,
      this.networkSequences.get(tabId) ?? 0,
      since,
      limit,
      (entry) => projectNetworkEntry(entry, maxTextChars),
    );
    return {
      tab_id: tabId,
      entries,
      next_since: nextSince,
      truncated,
    };
  }

  /** Cookie management via CDP `Network.*` methods. */
  async getCookies(tabId: number, url: string | undefined): Promise<{ cookies?: CdpCookie[] }> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    const params: Record<string, unknown> = {};
    if (url) params.url = url;
    return await this.send<{ cookies?: CdpCookie[] }>(tabId, "Network.getCookies", params);
  }

  async setCookie(
    tabId: number,
    cookie: {
      name: string;
      value: string;
      domain?: string;
      path?: string;
      expires?: number;
      httpOnly?: boolean;
      secure?: boolean;
      sameSite?: string;
      priority?: string;
    },
  ): Promise<{ ok?: boolean }> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    return await this.send<{ ok?: boolean }>(tabId, "Network.setCookie", {
      cookie: {
        name: cookie.name,
        value: cookie.value,
        ...(cookie.domain ? { domain: cookie.domain } : {}),
        ...(cookie.path ? { path: cookie.path } : {}),
        ...(cookie.expires ? { expires: cookie.expires } : {}),
        ...(cookie.httpOnly !== undefined ? { httpOnly: cookie.httpOnly } : {}),
        ...(cookie.secure !== undefined ? { secure: cookie.secure } : {}),
        ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
        ...(cookie.priority ? { priority: cookie.priority } : {}),
      },
    });
  }

  async deleteCookie(
    tabId: number,
    name: string,
    domain?: string,
    path?: string,
    url?: string,
  ): Promise<{ ok?: boolean; deletedCount?: number }> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    const params: Record<string, unknown> = { name };
    if (url) {
      params.url = url;
    } else {
      if (domain) params.domain = domain;
      if (path) params.path = path;
    }
    return await this.send<{ ok?: boolean; deletedCount?: number }>(
      tabId,
      "Network.deleteCookies",
      params,
    );
  }

  /** Fetch the response body for a network request via CDP `Network.getResponseBody`. */
  async getResponseBody(
    tabId: number,
    requestId: string,
  ): Promise<{ body?: string; base64Encoded?: boolean }> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    return await this.send<{ body?: string; base64Encoded?: boolean }>(
      tabId,
      "Network.getResponseBody",
      { requestId },
    );
  }

  /** Fetch the request POST data via CDP `Network.getRequestPostData`. */
  async getRequestPostData(
    tabId: number,
    requestId: string,
  ): Promise<{ postData?: string; base64Encoded?: boolean; error?: string }> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    return await this.send<{
      postData?: string;
      base64Encoded?: boolean;
      error?: string;
    }>(tabId, "Network.getRequestPostData", { requestId });
  }

  /** DOM search via CDP `DOM.performSearch` / `DOM.getSearchResults` / `DOM.discardSearchResults`. */
  async performSearch(
    tabId: number,
    query: string,
    maxResults?: number,
  ): Promise<{ searchId?: number; resultCount?: number }> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    return await this.send<{ searchId?: number; resultCount?: number }>(
      tabId,
      "DOM.performSearch",
      {
        query,
        ...(maxResults ? { maxResults } : {}),
      },
    );
  }

  async getSearchResults(
    tabId: number,
    searchId: number,
    fromIndex: number,
    toIndex: number,
  ): Promise<Array<{ nodeId?: number; backendNodeId?: number }>> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    return await this.send<Array<{ nodeId?: number; backendNodeId?: number }>>(
      tabId,
      "DOM.getSearchResults",
      {
        searchId,
        fromIndex,
        toIndex,
      },
    );
  }

  async getOuterHTML(
    tabId: number,
    nodeId?: number,
    backendNodeId?: number,
  ): Promise<{ outerHTML?: string }> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    const params: Record<string, unknown> = {};
    if (nodeId) params.nodeId = nodeId;
    if (backendNodeId) params.backendNodeId = backendNodeId;
    return await this.send<{ outerHTML?: string }>(tabId, "DOM.getOuterHTML", params);
  }

  async discardSearchResults(tabId: number, searchId: number): Promise<unknown> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    return await this.send<unknown>(tabId, "DOM.discardSearchResults", {
      searchId,
    });
  }

  /** Event listeners via CDP `DOMDebugger.getEventListeners`. */
  async getEventListeners(
    tabId: number,
    _objectId?: string,
    eventType?: string,
  ): Promise<{
    listeners?: Array<{
      type?: string;
      useCapture?: boolean;
      passive?: boolean;
      once?: boolean;
      scriptId?: string;
      url?: string;
      lineNumber?: number;
      columnNumber?: number;
      listenerId?: number;
    }>;
  }> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    return await this.send<{
      listeners?: Array<{
        type?: string;
        useCapture?: boolean;
        passive?: boolean;
        once?: boolean;
        scriptId?: string;
        url?: string;
        lineNumber?: number;
        columnNumber?: number;
        listenerId?: number;
      }>;
    }>(tabId, "DOMDebugger.getEventListeners", {
      ...(eventType ? { eventType } : {}),
    });
  }

  /** Detach if attached; never throws. */
  async detach(tabId: number): Promise<void> {
    this.attachInFlight.delete(tabId);
    if (!this.attachedTabs.has(tabId)) return;
    this.attachedTabs.delete(tabId);
    this.clearDialogState(tabId);
    this.clearConsoleState(tabId);
    this.clearNetworkState(tabId);
    try {
      await this.api.detach({ tabId });
    } catch (err) {
      // Tab may already be gone — Chrome auto-detaches on close. Log
      // at debug so production builds aren't noisy.
      console.debug("[bsk cdp] detach failed (likely tab already closed)", err);
    }
  }

  /** True iff `ensureAttached(tabId)` has succeeded since the last detach. */
  isAttached(tabId: number): boolean {
    return this.attachedTabs.has(tabId);
  }

  /** Remember that `sessionId` used CDP on `tabId` so stop can detach it. */
  trackSessionTab(sessionId: string, tabId: number): void {
    const owners = this.tabOwners.get(tabId) ?? new Set<string>();
    owners.add(sessionId);
    this.tabOwners.set(tabId, owners);
  }

  /** Subscribe to all CDP events. Returned disposable removes the listener. */
  onEvent(handler: (source: chrome.debugger.Debuggee, method: string, params: unknown) => void): {
    dispose(): void;
  } {
    this.api.onEvent.addListener(handler);
    return {
      dispose: () => this.api.onEvent.removeListener(handler),
    };
  }

  /** Best-effort detach of every cached tab. Used on session.stop. */
  async detachAll(): Promise<void> {
    const tabs = Array.from(this.attachedTabs);
    this.attachInFlight.clear();
    this.tabOwners.clear();
    this.attachedTabs.clear();
    this.dialogBuffers.clear();
    this.dialogSequences.clear();
    this.consoleBuffers.clear();
    this.consoleSequences.clear();
    this.consoleDomainsEnabledTabs.clear();
    this.networkBuffers.clear();
    this.networkSequences.clear();
    this.networkDomainsEnabledTabs.clear();
    this.networkRequestMeta.clear();
    await Promise.all(
      tabs.map(async (tabId) => {
        try {
          await this.api.detach({ tabId });
        } catch (err) {
          console.debug("[bsk cdp] detachAll: tab already gone", { tabId, err });
        }
      }),
    );
  }

  private async enablePageDomain(tabId: number): Promise<void> {
    await this.api.sendCommand({ tabId }, "Page.enable", {});
  }

  private async enableConsoleDomains(tabId: number): Promise<void> {
    if (this.consoleDomainsEnabledTabs.has(tabId)) return;
    // Mark the tab only after both domains enable successfully — a
    // transient failure (e.g. restricted page during attach) must leave
    // the tab unmarked so a later `ensureConsoleCapture` can retry,
    // instead of silently returning no console output forever. Mirrors
    // `enableNetworkDomain`, which records the tab after success only.
    let failed = false;
    for (const method of ["Runtime.enable", "Log.enable"]) {
      try {
        await this.api.sendCommand({ tabId }, method, {});
      } catch (err) {
        failed = true;
        console.debug("[bsk cdp] console domain enable failed", { tabId, method, err });
      }
    }
    if (!failed) {
      this.consoleDomainsEnabledTabs.add(tabId);
    }
  }

  private async enableNetworkDomain(tabId: number): Promise<void> {
    if (this.networkDomainsEnabledTabs.has(tabId)) return;
    await this.api.sendCommand({ tabId }, "Network.enable", {});
    this.networkDomainsEnabledTabs.add(tabId);
  }

  private async enableNetworkDomainBestEffort(tabId: number): Promise<void> {
    try {
      await this.enableNetworkDomain(tabId);
    } catch (err) {
      console.debug("[bsk cdp] network domain enable failed", { tabId, err });
    }
  }

  private async enableWsDomain(tabId: number): Promise<void> {
    if (this.wsDomainsEnabledTabs.has(tabId)) return;
    await this.api.sendCommand({ tabId }, "WebSocket.enable", {});
    this.wsDomainsEnabledTabs.add(tabId);
  }

  private async enableWsDomainBestEffort(tabId: number): Promise<void> {
    try {
      await this.enableWsDomain(tabId);
    } catch (err) {
      console.debug("[bsk cdp] WebSocket domain enable failed", { tabId, err });
    }
  }

  /** Ensure CDP domains for WebSocket frame capture are enabled. */
  async ensureWsCapture(tabId: number): Promise<void> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    await this.enableWsDomain(tabId);
  }

  /** WebSocket frames observed on `tabId`. */
  wsFramesSince(
    tabId: number,
    since: number | undefined,
    limit: number,
    maxTextChars: number,
  ): WsFramesResult {
    const buf = this.wsFrameBuffers.get(tabId) ?? [];
    const { entries, nextSince, truncated } = readBufferedEntries(
      buf,
      this.wsFrameSequences.get(tabId) ?? 0,
      since,
      limit,
      (entry) => projectWsFrameEntry(entry, maxTextChars),
    );
    return {
      tab_id: tabId,
      frames: entries,
      next_since: nextSince,
      truncated,
    };
  }

  private bindDialogHandler(): void {
    if (this.dialogSubscription) return;
    const listener = (source: chrome.debugger.Debuggee, method: string, params: unknown) => {
      if (method !== "Page.javascriptDialogOpening") return;
      const tabId = source.tabId;
      if (typeof tabId !== "number") return;
      void this.onJavaScriptDialogOpening(tabId, params);
    };
    this.api.onEvent.addListener(listener);
    this.dialogSubscription = {
      dispose: () => this.api.onEvent.removeListener(listener),
    };
  }

  private async onJavaScriptDialogOpening(tabId: number, params: unknown): Promise<void> {
    const parsed = parseDialogOpeningParams(params);
    try {
      const handleParams: { accept: boolean; promptText?: string } = { accept: true };
      if (parsed.type === "prompt") {
        handleParams.promptText = parsed.defaultPrompt ?? "";
      }
      await this.api.sendCommand({ tabId }, "Page.handleJavaScriptDialog", handleParams);
      const sequence = (this.dialogSequences.get(tabId) ?? 0) + 1;
      this.dialogSequences.set(tabId, sequence);
      this.appendDialog(tabId, {
        tab_id: tabId,
        type: parsed.type,
        message: parsed.message,
        url: parsed.url,
        default_prompt: parsed.defaultPrompt,
        has_browser_handler: parsed.hasBrowserHandler,
        handled: "accepted",
        sequence,
      });
    } catch (err) {
      console.debug("[bsk cdp] Page.handleJavaScriptDialog failed", { tabId, err });
    }
  }

  private appendDialog(tabId: number, entry: JavaScriptDialogInfo): void {
    const buf = this.dialogBuffers.get(tabId) ?? [];
    buf.push(entry);
    while (buf.length > MAX_DIALOG_BUFFER) {
      buf.shift();
    }
    this.dialogBuffers.set(tabId, buf);
  }

  private clearDialogState(tabId: number): void {
    this.dialogBuffers.delete(tabId);
    this.dialogSequences.delete(tabId);
  }

  private bindConsoleHandler(): void {
    if (this.consoleSubscription) return;
    const listener = (source: chrome.debugger.Debuggee, method: string, params: unknown) => {
      const tabId = source.tabId;
      if (typeof tabId !== "number") return;
      switch (method) {
        case "Runtime.consoleAPICalled":
          this.appendConsole(tabId, parseConsoleApiCalled(params));
          break;
        case "Runtime.exceptionThrown":
          this.appendConsole(tabId, parseExceptionThrown(params));
          break;
        case "Log.entryAdded":
          this.appendConsole(tabId, parseLogEntry(params));
          break;
      }
    };
    this.api.onEvent.addListener(listener);
    this.consoleSubscription = {
      dispose: () => this.api.onEvent.removeListener(listener),
    };
  }

  private appendConsole(tabId: number, entry: ParsedConsoleEntry | null): void {
    if (!entry) return;
    const sequence = (this.consoleSequences.get(tabId) ?? 0) + 1;
    this.consoleSequences.set(tabId, sequence);
    appendBoundedEntry(this.consoleBuffers, tabId, { ...entry, sequence }, MAX_CONSOLE_BUFFER);
  }

  private clearConsoleState(tabId: number): void {
    this.consoleBuffers.delete(tabId);
    this.consoleSequences.delete(tabId);
    this.consoleDomainsEnabledTabs.delete(tabId);
  }

  private bindNetworkHandler(): void {
    if (this.networkSubscription) return;
    const listener = (source: chrome.debugger.Debuggee, method: string, params: unknown) => {
      const tabId = source.tabId;
      if (typeof tabId !== "number") return;
      switch (method) {
        case "Network.requestWillBeSent":
          this.rememberNetworkRequest(tabId, params);
          break;
        case "Network.responseReceived":
          this.appendNetwork(
            tabId,
            parseNetworkResponse(this.takeNetworkRequest(tabId, params), params),
          );
          break;
        case "Network.loadingFailed":
          this.appendNetwork(
            tabId,
            parseNetworkFailure(this.takeNetworkRequest(tabId, params), params),
          );
          break;
      }
    };
    this.api.onEvent.addListener(listener);
    this.networkSubscription = {
      dispose: () => this.api.onEvent.removeListener(listener),
    };
  }

  private appendNetwork(tabId: number, entry: ParsedNetworkEntry | null): void {
    if (!entry) return;
    const sequence = (this.networkSequences.get(tabId) ?? 0) + 1;
    this.networkSequences.set(tabId, sequence);
    appendBoundedEntry(this.networkBuffers, tabId, { ...entry, sequence }, MAX_NETWORK_BUFFER);
  }

  private appendWsFrame(tabId: number, entry: ParsedWsFrameEntry | null): void {
    if (!entry) return;
    const sequence = (this.wsFrameSequences.get(tabId) ?? 0) + 1;
    this.wsFrameSequences.set(tabId, sequence);
    appendBoundedEntry(this.wsFrameBuffers, tabId, { ...entry, sequence }, MAX_WS_BUFFER);
  }

  private bindWsFramesHandler(): void {
    if (this.wsSubscription) return;
    const listener = (source: chrome.debugger.Debuggee, method: string, params: unknown) => {
      const tabId = source.tabId;
      if (typeof tabId !== "number") return;
      switch (method) {
        case "WebSocket.frameSent":
        case "WebSocket.frameReceived":
        case "WebSocket.requestServed":
          this.appendWsFrame(tabId, parseWsFrame(method, params));
          break;
      }
    };
    this.api.onEvent.addListener(listener);
    this.wsSubscription = {
      dispose: () => this.api.onEvent.removeListener(listener),
    };
  }

  /** CDP `Fetch.enable` — start intercepting matching requests. */
  async fetchEnable(
    tabId: number,
    patterns?: { url?: string; urlMatchMode?: string; requestStage?: string }[],
  ): Promise<{ enabled?: boolean }> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    const params: Record<string, unknown> = { enable: true };
    if (patterns && patterns.length > 0) params.patterns = patterns;
    return await this.send<{ enabled?: boolean }>(tabId, "Fetch.enable", params);
  }

  /** CDP `Fetch.disable` — stop intercepting. */
  async fetchDisable(tabId: number): Promise<void> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    await this.send(tabId, "Fetch.disable", {});
  }

  /** CDP `Fetch.continueRequest` — continue a paused request. */
  async fetchContinueRequest(
    tabId: number,
    requestId: string,
    params?: {
      method?: string;
      url?: string;
      headers?: Array<{ name: string; value: string }>;
      postData?: string;
    },
  ): Promise<void> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    await this.send(tabId, "Fetch.continueRequest", { requestId, ...params });
  }

  /** CDP `Fetch.fulfillRequest` — reply to a paused request. */
  async fetchFulfillRequest(
    tabId: number,
    requestId: string,
    params?: {
      responseCode?: number;
      responsePhrase?: string;
      headers?: Array<{ name: string; value: string }>;
      body?: string;
    },
  ): Promise<void> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    await this.send(tabId, "Fetch.fulfillRequest", { requestId, ...params });
  }

  /** CDP `Fetch.failRequest` — fail a paused request. */
  async fetchFailRequest(
    tabId: number,
    requestId: string,
    errorReason: string,
  ): Promise<void> {
    if (!this.attachedTabs.has(tabId)) {
      await this.ensureAttached(tabId);
    }
    await this.send(tabId, "Fetch.failRequest", { requestId, errorReason });
  }

  /** Remember `requestWillBeSent` metadata so responses/failures can be attributed. */
  private rememberNetworkRequest(tabId: number, params: unknown): void {
    const raw = (params ?? {}) as Record<string, unknown>;
    const id = typeof raw.requestId === "string" ? raw.requestId : undefined;
    const request = (raw.request ?? {}) as Record<string, unknown>;
    if (!id || typeof request.url !== "string") return;
    const url = truncateText(request.url, MAX_NETWORK_FIELD_LENGTH);
    const method = truncateOptionalText(
      typeof request.method === "string" ? request.method : undefined,
      MAX_NETWORK_FIELD_LENGTH,
    );
    const resourceType = truncateOptionalText(
      typeof raw.type === "string" ? raw.type : undefined,
      MAX_NETWORK_FIELD_LENGTH,
    );
    const tabMeta = this.networkRequestMeta.get(tabId) ?? new Map<string, NetworkRequestMeta>();
    tabMeta.delete(id);
    tabMeta.set(id, {
      url: url.text,
      method: method?.text,
      resourceType: resourceType?.text,
      truncated:
        url.truncated || (method?.truncated ?? false) || (resourceType?.truncated ?? false),
    });
    while (tabMeta.size > MAX_NETWORK_REQUEST_META) {
      const oldest = tabMeta.keys().next().value;
      if (oldest === undefined) break;
      tabMeta.delete(oldest);
    }
    this.networkRequestMeta.set(tabId, tabMeta);
  }

  /** Consume request metadata once its response or failure has been observed. */
  private takeNetworkRequest(tabId: number, params: unknown): NetworkRequestMeta | undefined {
    const raw = (params ?? {}) as Record<string, unknown>;
    const id = typeof raw.requestId === "string" ? raw.requestId : undefined;
    if (!id) return undefined;
    const tabMeta = this.networkRequestMeta.get(tabId);
    const info = tabMeta?.get(id);
    tabMeta?.delete(id);
    if (tabMeta?.size === 0) this.networkRequestMeta.delete(tabId);
    return info;
  }

  private clearNetworkState(tabId: number): void {
    this.networkBuffers.delete(tabId);
    this.networkSequences.delete(tabId);
    this.networkDomainsEnabledTabs.delete(tabId);
    this.networkRequestMeta.delete(tabId);
  }

  private bindAutoDetach(): void {
    if (this.detachSubscription) return;
    const listener = (source: chrome.debugger.Debuggee, _reason: string) => {
      if (typeof source.tabId === "number") {
        this.attachedTabs.delete(source.tabId);
        this.attachInFlight.delete(source.tabId);
        this.tabOwners.delete(source.tabId);
        this.clearDialogState(source.tabId);
        this.clearConsoleState(source.tabId);
        this.clearNetworkState(source.tabId);
      }
    };
    this.api.onDetach.addListener(listener);
    this.detachSubscription = {
      dispose: () => this.api.onDetach.removeListener(listener),
    };
  }

  /** Remove internal Chrome event listeners; tests and SW teardown call this. */
  dispose(): void {
    this.detachSubscription?.dispose();
    this.detachSubscription = null;
    this.dialogSubscription?.dispose();
    this.dialogSubscription = null;
    this.consoleSubscription?.dispose();
    this.consoleSubscription = null;
    this.networkSubscription?.dispose();
    this.networkSubscription = null;
  }

  /** Detach tabs only when no other live session has claimed them. */
  async detachSession(sessionId: string): Promise<void> {
    const tabsToDetach: number[] = [];
    for (const [tabId, owners] of this.tabOwners) {
      owners.delete(sessionId);
      if (owners.size === 0) {
        this.tabOwners.delete(tabId);
        tabsToDetach.push(tabId);
      }
    }
    await Promise.all(tabsToDetach.map((tabId) => this.detach(tabId)));
  }
}

function appendBoundedEntry<T>(
  buffers: Map<number, T[]>,
  tabId: number,
  entry: T,
  maxEntries: number,
): void {
  const buffer = buffers.get(tabId) ?? [];
  buffer.push(entry);
  while (buffer.length > maxEntries) buffer.shift();
  buffers.set(tabId, buffer);
}

function readBufferedEntries<
  TEntry extends { sequence: number },
  TProjected extends { sequence: number; truncated: boolean },
>(
  buffer: TEntry[],
  currentSequence: number,
  since: number | undefined,
  limit: number,
  project: (entry: TEntry) => TProjected,
): { entries: TProjected[]; nextSince: number; truncated: boolean } {
  const hasCursor = typeof since === "number";
  const candidates = hasCursor ? buffer.filter((entry) => entry.sequence > since) : buffer;
  const limited = hasCursor ? candidates.slice(0, limit) : candidates.slice(-limit);
  const entries = limited.map(project);
  const oldestSequence = buffer[0]?.sequence ?? currentSequence + 1;
  const droppedEntries =
    currentSequence > buffer.length && (!hasCursor || (since ?? 0) < oldestSequence - 1);
  return {
    entries,
    nextSince: entries.at(-1)?.sequence ?? currentSequence,
    truncated:
      droppedEntries ||
      candidates.length > limited.length ||
      entries.some((entry) => entry.truncated),
  };
}

function parseDialogOpeningParams(params: unknown): ParsedDialogOpening {
  const raw = (params ?? {}) as Record<string, unknown>;
  const type = normalizeDialogType(raw.type);
  const message = truncateDialogField(typeof raw.message === "string" ? raw.message : "");
  const url = typeof raw.url === "string" ? truncateDialogField(raw.url) : undefined;
  const defaultPrompt =
    typeof raw.defaultPrompt === "string" ? truncateDialogField(raw.defaultPrompt) : undefined;
  const hasBrowserHandler =
    typeof raw.hasBrowserHandler === "boolean" ? raw.hasBrowserHandler : undefined;
  return { type, message, url, defaultPrompt, hasBrowserHandler };
}

function normalizeDialogType(value: unknown): JavaScriptDialogType {
  switch (value) {
    case "alert":
    case "confirm":
    case "prompt":
    case "beforeunload":
      return value;
    default:
      return "alert";
  }
}

function truncateDialogField(value: string): string {
  if (value.length <= MAX_DIALOG_FIELD_LENGTH) return value;
  return `${value.slice(0, MAX_DIALOG_FIELD_LENGTH)}... [truncated]`;
}

function parseConsoleApiCalled(params: unknown): ParsedConsoleEntry | null {
  const raw = (params ?? {}) as Record<string, unknown>;
  const args = Array.isArray(raw.args) ? raw.args : [];
  const text = args.map(remoteObjectToText).filter(Boolean).join(" ");
  const stackTrace = parseStackTrace(raw.stackTrace);
  const top = stackTrace[0];
  return makeConsoleEntry({
    kind: "console",
    level: typeof raw.type === "string" ? raw.type : "log",
    text,
    url: top?.url,
    line: top?.line,
    column: top?.column,
    timestamp: typeof raw.timestamp === "number" ? raw.timestamp : undefined,
    stack_trace: stackTrace,
  });
}

function parseExceptionThrown(params: unknown): ParsedConsoleEntry | null {
  const raw = (params ?? {}) as Record<string, unknown>;
  const details = (raw.exceptionDetails ?? {}) as Record<string, unknown>;
  const exception = (details.exception ?? {}) as Record<string, unknown>;
  const text =
    firstLine(typeof exception.description === "string" ? exception.description : undefined) ||
    firstLine(typeof details.text === "string" ? details.text : undefined) ||
    "Uncaught (unknown error)";
  return makeConsoleEntry({
    kind: "exception",
    level: "error",
    text,
    url: typeof details.url === "string" ? details.url : undefined,
    line: typeof details.lineNumber === "number" ? details.lineNumber + 1 : undefined,
    column: typeof details.columnNumber === "number" ? details.columnNumber + 1 : undefined,
    timestamp: typeof raw.timestamp === "number" ? raw.timestamp : undefined,
    stack_trace: parseStackTrace(details.stackTrace),
  });
}

function parseLogEntry(params: unknown): ParsedConsoleEntry | null {
  const raw = (params ?? {}) as Record<string, unknown>;
  const entry = (raw.entry ?? {}) as Record<string, unknown>;
  return makeConsoleEntry({
    kind: "log",
    level: typeof entry.level === "string" ? entry.level : "info",
    text: typeof entry.text === "string" ? entry.text : "",
    url: typeof entry.url === "string" ? entry.url : undefined,
    line: typeof entry.lineNumber === "number" ? entry.lineNumber : undefined,
    timestamp: typeof entry.timestamp === "number" ? entry.timestamp : undefined,
    stack_trace: [],
  });
}

function makeConsoleEntry(input: {
  kind: ConsoleEntryKind;
  level: string;
  text: string;
  url?: string;
  line?: number;
  column?: number;
  timestamp?: number;
  stack_trace: ConsoleStackFrame[];
}): ParsedConsoleEntry {
  const projected = truncateText(input.text, MAX_CONSOLE_FIELD_LENGTH);
  return {
    kind: input.kind,
    level: input.level,
    text: projected.text,
    url: truncateOptionalConsoleField(input.url),
    line: input.line,
    column: input.column,
    timestamp: input.timestamp,
    stack_trace: input.stack_trace.slice(0, MAX_CONSOLE_STACK_FRAMES).map((frame) => ({
      function_name: truncateOptionalConsoleField(frame.function_name),
      url: truncateOptionalConsoleField(frame.url),
      line: frame.line,
      column: frame.column,
    })),
    truncated: projected.truncated || input.stack_trace.length > MAX_CONSOLE_STACK_FRAMES,
  };
}

function projectConsoleEntry(
  entry: ConsoleEntry,
  maxTextChars: number,
  includeStack: boolean,
): ConsoleEntry {
  const projected = truncateText(entry.text, maxTextChars);
  return {
    sequence: entry.sequence,
    kind: entry.kind,
    level: entry.level,
    text: projected.text,
    url: entry.url,
    line: entry.line,
    column: entry.column,
    timestamp: entry.timestamp,
    ...(includeStack && entry.stack_trace && entry.stack_trace.length > 0
      ? { stack_trace: entry.stack_trace }
      : {}),
    truncated: entry.truncated || projected.truncated,
  };
}

function remoteObjectToText(value: unknown): string {
  const raw = (value ?? {}) as Record<string, unknown>;
  if ("value" in raw && raw.value !== undefined) return String(raw.value);
  if (typeof raw.description === "string") return raw.description;
  if (typeof raw.unserializableValue === "string") return raw.unserializableValue;
  if (typeof raw.type === "string") return `[${raw.type}]`;
  return "";
}

function parseStackTrace(value: unknown): ConsoleStackFrame[] {
  const raw = (value ?? {}) as Record<string, unknown>;
  const frames = Array.isArray(raw.callFrames) ? raw.callFrames : [];
  return frames
    .filter(
      (frame): frame is Record<string, unknown> => frame !== null && typeof frame === "object",
    )
    .map((frame) => ({
      function_name:
        typeof frame.functionName === "string" && frame.functionName.length > 0
          ? frame.functionName
          : undefined,
      url: typeof frame.url === "string" && frame.url.length > 0 ? frame.url : undefined,
      line: typeof frame.lineNumber === "number" ? frame.lineNumber + 1 : undefined,
      column: typeof frame.columnNumber === "number" ? frame.columnNumber + 1 : undefined,
    }));
}

function firstLine(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return value.split(/\r?\n/, 1)[0] || undefined;
}

function truncateText(value: string, maxChars: number): { text: string; truncated: boolean } {
  if (value.length <= maxChars) return { text: value, truncated: false };
  return { text: value.slice(0, maxChars), truncated: true };
}

function truncateOptionalText(
  value: string | undefined,
  maxChars: number,
): { text: string; truncated: boolean } | undefined {
  return value === undefined ? undefined : truncateText(value, maxChars);
}

function truncateOptionalConsoleField(value: string | undefined): string | undefined {
  return truncateOptionalText(value, MAX_CONSOLE_FIELD_LENGTH)?.text;
}

function parseNetworkResponse(
  info: NetworkRequestMeta | undefined,
  params: unknown,
): ParsedNetworkEntry | null {
  const raw = (params ?? {}) as Record<string, unknown>;
  const response = (raw.response ?? {}) as Record<string, unknown>;
  const hasResponseUrl = typeof response.url === "string";
  const url = hasResponseUrl ? (response.url as string) : info?.url;
  if (!url) return null;
  return makeNetworkEntry({
    kind: "response",
    method: info?.method,
    url,
    request_id: raw.requestId as string | undefined,
    status: typeof response.status === "number" ? response.status : undefined,
    status_text: typeof response.statusText === "string" ? response.statusText : undefined,
    mime_type: typeof response.mimeType === "string" ? response.mimeType : undefined,
    resource_type: typeof raw.type === "string" ? raw.type : info?.resourceType,
    timestamp: typeof raw.timestamp === "number" ? raw.timestamp : undefined,
    truncated: info?.truncated === true,
  });
}

function parseNetworkFailure(
  info: NetworkRequestMeta | undefined,
  params: unknown,
): ParsedNetworkEntry | null {
  const raw = (params ?? {}) as Record<string, unknown>;
  return makeNetworkEntry({
    kind: "failure",
    method: info?.method,
    url: info?.url,
    request_id: raw.requestId as string | undefined,
    error_text: typeof raw.errorText === "string" ? raw.errorText : undefined,
    resource_type: typeof raw.type === "string" ? raw.type : info?.resourceType,
    timestamp: typeof raw.timestamp === "number" ? raw.timestamp : undefined,
    truncated: info?.truncated === true,
  });
}

function makeNetworkEntry(input: {
  kind: NetworkEntryKind;
  method?: string;
  url?: string;
  request_id?: string;
  status?: number;
  status_text?: string;
  mime_type?: string;
  resource_type?: string;
  error_text?: string;
  timestamp?: number;
  truncated?: boolean;
}): ParsedNetworkEntry {
  const projectedMethod = truncateOptionalText(input.method, MAX_NETWORK_FIELD_LENGTH);
  const projectedUrl = truncateOptionalText(input.url, MAX_NETWORK_FIELD_LENGTH);
  const projectedStatusText = truncateOptionalText(input.status_text, MAX_NETWORK_FIELD_LENGTH);
  const projectedMimeType = truncateOptionalText(input.mime_type, MAX_NETWORK_FIELD_LENGTH);
  const projectedResourceType = truncateOptionalText(input.resource_type, MAX_NETWORK_FIELD_LENGTH);
  const projectedError =
    input.error_text !== undefined
      ? truncateText(input.error_text, MAX_NETWORK_FIELD_LENGTH)
      : undefined;
  return {
    kind: input.kind,
    method: projectedMethod?.text,
    url: projectedUrl?.text,
    request_id: input.request_id,
    status: input.status,
    status_text: projectedStatusText?.text,
    mime_type: projectedMimeType?.text,
    resource_type: projectedResourceType?.text,
    error_text: projectedError?.text,
    timestamp: input.timestamp,
    truncated:
      input.truncated === true ||
      (projectedMethod?.truncated ?? false) ||
      (projectedUrl?.truncated ?? false) ||
      (projectedStatusText?.truncated ?? false) ||
      (projectedMimeType?.truncated ?? false) ||
      (projectedResourceType?.truncated ?? false) ||
      (projectedError?.truncated ?? false),
  };
}

function projectNetworkEntry(entry: NetworkEntry, maxTextChars: number): NetworkEntry {
  const projectedUrl = truncateOptionalText(entry.url, maxTextChars);
  const projectedError =
    entry.error_text !== undefined ? truncateText(entry.error_text, maxTextChars) : undefined;
  return {
    sequence: entry.sequence,
    kind: entry.kind,
    method: entry.method,
    url: projectedUrl?.text,
    status: entry.status,
    status_text: entry.status_text,
    mime_type: entry.mime_type,
    resource_type: entry.resource_type,
    error_text: projectedError?.text,
    timestamp: entry.timestamp,
    truncated:
      entry.truncated || (projectedUrl?.truncated ?? false) || (projectedError?.truncated ?? false),
  };
}

function parseWsFrame(method: string, params: unknown): ParsedWsFrameEntry | null {
  const raw = (params ?? {}) as Record<string, unknown>;
  const direction = method === "WebSocket.frameSent" ? "sent" : "received";
  const opcode = typeof raw.opcode === "string" ? (raw.opcode as WsFrameOpcode) : "text";
  const url = typeof raw.url === "string" ? raw.url : undefined;
  const timestamp = typeof raw.timestamp === "number" ? raw.timestamp : undefined;
  const byteSize = typeof raw.payloadData === "string" ? raw.payloadData.length : 0;
  const truncated = false;

  const closeCode = typeof raw.closeCode === "number" ? raw.closeCode : undefined;
  const closeReason = typeof raw.reason === "string" ? raw.reason : undefined;

  return {
    direction,
    opcode,
    url: truncateOptionalText(url, MAX_WS_FIELD_LENGTH)?.text,
    text: "",
    truncated,
    byte_size: byteSize,
    timestamp,
    close_code: closeCode,
    close_reason: closeReason,
  };
}

function projectWsFrameEntry(entry: WsFrameEntry, maxTextChars: number): WsFrameEntry {
  const projectedUrl = truncateOptionalText(entry.url, maxTextChars);
  const projectedText = truncateText(entry.text, maxTextChars);
  const projectedCloseReason =
    entry.close_reason !== undefined ? truncateText(entry.close_reason, maxTextChars) : undefined;
  return {
    direction: entry.direction,
    opcode: entry.opcode,
    url: projectedUrl?.text,
    text: projectedText.text,
    truncated: entry.truncated || projectedText.truncated || (projectedUrl?.truncated ?? false),
    byte_size: entry.byte_size,
    timestamp: entry.timestamp,
    close_code: entry.close_code,
    close_reason: projectedCloseReason?.text,
  };
}

function normalizeError(err: unknown): Error {
  if (err instanceof Error) return err;
  if (typeof err === "string") return new Error(err);
  if (err && typeof err === "object" && "message" in err) {
    return new Error(String((err as { message: unknown }).message));
  }
  return new Error("unknown chrome.debugger error");
}
