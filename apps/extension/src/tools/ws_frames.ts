import { ChromiumCdp } from "@/browser-driver/chromium-cdp";
import type { SessionManager } from "@/session-manager/manager";
import type { RpcError, WsFramesParams, WsFramesResult } from "@/transport/types";
import {
  type ChromeTabsApi,
  chromeTabsApi,
  isRpcError,
  lookupSession,
  parseBufferedReadBounds,
  resolveTargetTab,
} from "./shared";

export interface WsFramesCdpRunner {
  trackSessionTab?(sessionId: string, tabId: number): void;
  ensureWsCapture(tabId: number): Promise<void>;
  wsFramesSince(
    tabId: number,
    since: number | undefined,
    limit: number,
    maxTextChars: number,
  ): WsFramesResult;
}

export interface WsFramesDeps {
  cdp: WsFramesCdpRunner;
  tabsApi: ChromeTabsApi;
}

function defaultWsFramesDeps(): WsFramesDeps {
  return {
    cdp: new ChromiumCdp() as unknown as WsFramesCdpRunner,
    tabsApi: chromeTabsApi,
  };
}

export async function handleWsFrames(
  manager: SessionManager,
  params: WsFramesParams,
  deps: WsFramesDeps = defaultWsFramesDeps(),
): Promise<WsFramesResult | RpcError> {
  const ctxOrErr = lookupSession(manager, params, "ws_frames");
  if (isRpcError(ctxOrErr)) return ctxOrErr;
  const bounds = parseBufferedReadBounds(params);
  if (isRpcError(bounds)) return bounds;
  const target = await resolveTargetTab(manager, ctxOrErr, params.tab_id, deps.tabsApi);
  if (isRpcError(target)) return target;

  try {
    deps.cdp.trackSessionTab?.(ctxOrErr.sessionId, target.tabId);
    await deps.cdp.ensureWsCapture(target.tabId);
    return deps.cdp.wsFramesSince(target.tabId, bounds.since, bounds.limit, bounds.maxTextChars);
  } catch (err) {
    return {
      code: "cdp_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
