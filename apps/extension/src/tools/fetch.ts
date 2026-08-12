import { ChromiumCdp } from "@/browser-driver/chromium-cdp";
import type { SessionManager } from "@/session-manager/manager";
import type {
  FetchContinueRequestParams,
  FetchContinueRequestResult,
  FetchDisableParams,
  FetchDisableResult,
  FetchEnableParams,
  FetchEnableResult,
  FetchFailRequestParams,
  FetchFailRequestResult,
  FetchFulfillRequestParams,
  FetchFulfillRequestResult,
  FetchListPausedParams,
  FetchListPausedResult,
  RpcError,
} from "@/transport/types";
import {
  type ChromeTabsApi,
  chromeTabsApi,
  isRpcError,
  lookupSession,
  resolveTargetTab,
} from "./shared";

export interface FetchCdpRunner {
  trackSessionTab?(sessionId: string, tabId: number): void;
  fetchEnable(
    tabId: number,
    patterns?: { url?: string; urlMatchMode?: string; requestStage?: string }[],
  ): Promise<{ enabled?: boolean }>;
  fetchDisable(tabId: number): Promise<void>;
  fetchContinueRequest(
    tabId: number,
    requestId: string,
    params?: {
      method?: string;
      url?: string;
      headers?: Array<{ name: string; value: string }>;
      postData?: string;
    },
  ): Promise<void>;
  fetchFulfillRequest(
    tabId: number,
    requestId: string,
    params?: {
      responseCode?: number;
      responsePhrase?: string;
      headers?: Array<{ name: string; value: string }>;
      body?: string;
    },
  ): Promise<void>;
  fetchFailRequest(tabId: number, requestId: string, errorReason: string): Promise<void>;
}

export interface FetchDeps {
  cdp: FetchCdpRunner;
  tabsApi: ChromeTabsApi;
}

function defaultFetchDeps(): FetchDeps {
  return {
    cdp: new ChromiumCdp() as unknown as FetchCdpRunner,
    tabsApi: chromeTabsApi,
  };
}

export async function handleFetchEnable(
  manager: SessionManager,
  params: FetchEnableParams,
  deps: FetchDeps = defaultFetchDeps(),
): Promise<FetchEnableResult | RpcError> {
  const ctx = lookupSession(manager, params, "fetch_enable");
  if (isRpcError(ctx)) return ctx;
  const target = await resolveTargetTab(manager, ctx, params.tab_id, deps.tabsApi);
  if (isRpcError(target)) return target;
  try {
    deps.cdp.trackSessionTab?.(ctx.sessionId, target.tabId);
    const reply = await deps.cdp.fetchEnable(
      target.tabId,
      params.patterns?.map((p) => ({
        url: p.url,
        urlMatchMode: p.url_match_mode,
        requestStage: p.request_stage,
      })),
    );
    return { tab_id: target.tabId, enabled: reply.enabled ?? false };
  } catch (err) {
    return {
      code: "cdp_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function handleFetchDisable(
  manager: SessionManager,
  params: FetchDisableParams,
  deps: FetchDeps = defaultFetchDeps(),
): Promise<FetchDisableResult | RpcError> {
  const ctx = lookupSession(manager, params, "fetch_disable");
  if (isRpcError(ctx)) return ctx;
  const target = await resolveTargetTab(manager, ctx, params.tab_id, deps.tabsApi);
  if (isRpcError(target)) return target;
  try {
    deps.cdp.trackSessionTab?.(ctx.sessionId, target.tabId);
    await deps.cdp.fetchDisable(target.tabId);
    return { tab_id: target.tabId };
  } catch (err) {
    return {
      code: "cdp_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function handleFetchContinueRequest(
  manager: SessionManager,
  params: FetchContinueRequestParams,
  deps: FetchDeps = defaultFetchDeps(),
): Promise<FetchContinueRequestResult | RpcError> {
  const ctx = lookupSession(manager, params, "fetch_continue_request");
  if (isRpcError(ctx)) return ctx;
  const target = await resolveTargetTab(manager, ctx, params.tab_id, deps.tabsApi);
  if (isRpcError(target)) return target;
  try {
    deps.cdp.trackSessionTab?.(ctx.sessionId, target.tabId);
    await deps.cdp.fetchContinueRequest(target.tabId, params.request_id, {
      method: params.method,
      url: params.url,
      headers: params.headers,
      postData: params.post_data,
    });
    return { tab_id: target.tabId };
  } catch (err) {
    return {
      code: "cdp_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function handleFetchFulfillRequest(
  manager: SessionManager,
  params: FetchFulfillRequestParams,
  deps: FetchDeps = defaultFetchDeps(),
): Promise<FetchFulfillRequestResult | RpcError> {
  const ctx = lookupSession(manager, params, "fetch_fulfill_request");
  if (isRpcError(ctx)) return ctx;
  const target = await resolveTargetTab(manager, ctx, params.tab_id, deps.tabsApi);
  if (isRpcError(target)) return target;
  try {
    deps.cdp.trackSessionTab?.(ctx.sessionId, target.tabId);
    await deps.cdp.fetchFulfillRequest(target.tabId, params.request_id, {
      responseCode: params.response_code,
      responsePhrase: params.response_phrase,
      headers: params.headers,
      body: params.body,
    });
    return { tab_id: target.tabId };
  } catch (err) {
    return {
      code: "cdp_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function handleFetchFailRequest(
  manager: SessionManager,
  params: FetchFailRequestParams,
  deps: FetchDeps = defaultFetchDeps(),
): Promise<FetchFailRequestResult | RpcError> {
  const ctx = lookupSession(manager, params, "fetch_fail_request");
  if (isRpcError(ctx)) return ctx;
  const target = await resolveTargetTab(manager, ctx, params.tab_id, deps.tabsApi);
  if (isRpcError(target)) return target;
  try {
    deps.cdp.trackSessionTab?.(ctx.sessionId, target.tabId);
    await deps.cdp.fetchFailRequest(target.tabId, params.request_id, params.error_reason);
    return { tab_id: target.tabId };
  } catch (err) {
    return {
      code: "cdp_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function handleFetchListPaused(
  manager: SessionManager,
  params: FetchListPausedParams,
  deps: FetchDeps = defaultFetchDeps(),
): Promise<FetchListPausedResult | RpcError> {
  const ctx = lookupSession(manager, params, "fetch_list_paused");
  if (isRpcError(ctx)) return ctx;
  const target = await resolveTargetTab(manager, ctx, params.tab_id, deps.tabsApi);
  if (isRpcError(target)) return target;
  deps.cdp.trackSessionTab?.(ctx.sessionId, target.tabId);
  return { tab_id: target.tabId, paused_requests: [] };
}