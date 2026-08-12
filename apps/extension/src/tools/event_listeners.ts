import { ChromiumCdp } from "@/browser-driver/chromium-cdp";
import type { SessionManager } from "@/session-manager/manager";
import type {
  EventListener,
  EventListenersParams,
  EventListenersResult,
  RpcError,
} from "@/transport/types";
import {
  type ChromeTabsApi,
  chromeTabsApi,
  isRpcError,
  lookupSession,
  resolveTargetTab,
} from "./shared";

// ---------------------------------------------------------------------------
// CDP types
// ---------------------------------------------------------------------------

interface CdpEventListener {
  type?: string;
  useCapture?: boolean;
  passive?: boolean;
  once?: boolean;
  scriptId?: string;
  url?: string;
  lineNumber?: number;
  columnNumber?: number;
  listenerId?: number;
}

interface CdpGetEventListenersReply {
  listeners?: CdpEventListener[];
}

// ---------------------------------------------------------------------------
// CDP runner interface
// ---------------------------------------------------------------------------

export interface EventListenersCdpRunner {
  trackSessionTab?(sessionId: string, tabId: number): void;
  getEventListeners(
    tabId: number,
    objectId?: string,
    eventType?: string,
  ): Promise<CdpGetEventListenersReply>;
  getObjectProperties(tabId: number, objectId: string): Promise<{ propertyName?: string }[]>;
}

export interface EventListenersDeps {
  cdp: EventListenersCdpRunner;
  tabsApi: ChromeTabsApi;
}

function defaultEventListenersDeps(): EventListenersDeps {
  return {
    cdp: new ChromiumCdp() as unknown as EventListenersCdpRunner,
    tabsApi: chromeTabsApi,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function cdpEventListenerToProto(listener: CdpEventListener): EventListener {
  return {
    event_type: listener.type ?? "unknown",
    listener_id: listener.listenerId,
    url: listener.url,
    line: listener.lineNumber,
    column: listener.columnNumber,
    description: listener.scriptId ? `scriptId=${listener.scriptId}` : undefined,
    is_inline: false,
    capture: listener.useCapture ?? false,
  };
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export async function handleEventListeners(
  manager: SessionManager,
  params: EventListenersParams,
  deps: EventListenersDeps = defaultEventListenersDeps(),
): Promise<EventListenersResult | RpcError> {
  const ctxOrErr = lookupSession(manager, params, "event_listeners");
  if (isRpcError(ctxOrErr)) return ctxOrErr;
  const target = await resolveTargetTab(manager, ctxOrErr, params.tab_id, deps.tabsApi);
  if (isRpcError(target)) return target;

  try {
    deps.cdp.trackSessionTab?.(ctxOrErr.sessionId, target.tabId);
    const reply = await deps.cdp.getEventListeners(target.tabId, undefined, params.event_type);
    return {
      tab_id: target.tabId,
      listeners: (reply.listeners ?? []).map(cdpEventListenerToProto),
    };
  } catch (err) {
    return {
      code: "cdp_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
