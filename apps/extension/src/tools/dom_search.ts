import { ChromiumCdp } from "@/browser-driver/chromium-cdp";
import type { SessionManager } from "@/session-manager/manager";
import type {
  DomDiscardSearchResultsParams,
  DomDiscardSearchResultsResult,
  DomGetSearchResultsParams,
  DomGetSearchResultsResult,
  DomNodeInfo,
  DomSearchParams,
  DomSearchResult,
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

interface CdpDomSearchReply {
  searchId?: number;
  resultCount?: number;
}

interface CdpDomGetSearchResultsReply {
  nodeId?: number;
  backendNodeId?: number;
  searchId?: number;
}

interface CdpDomGetOuterHtmlReply {
  outerHTML?: string;
}

// ---------------------------------------------------------------------------
// CDP runner interface
// ---------------------------------------------------------------------------

export interface DomSearchCdpRunner {
  trackSessionTab?(sessionId: string, tabId: number): void;
  performSearch(tabId: number, query: string, maxResults?: number): Promise<CdpDomSearchReply>;
  getSearchResults(
    tabId: number,
    searchId: number,
    fromIndex: number,
    toIndex: number,
  ): Promise<CdpDomGetSearchResultsReply[]>;
  getOuterHTML(
    tabId: number,
    nodeId?: number,
    backendNodeId?: number,
  ): Promise<CdpDomGetOuterHtmlReply>;
  discardSearchResults(tabId: number, searchId: number): Promise<unknown>;
}

export interface DomSearchDeps {
  cdp: DomSearchCdpRunner;
  tabsApi: ChromeTabsApi;
}

function defaultDomSearchDeps(): DomSearchDeps {
  return {
    cdp: new ChromiumCdp() as unknown as DomSearchCdpRunner,
    tabsApi: chromeTabsApi,
  };
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export async function handleDomSearch(
  manager: SessionManager,
  params: DomSearchParams,
  deps: DomSearchDeps = defaultDomSearchDeps(),
): Promise<DomSearchResult | RpcError> {
  const ctxOrErr = lookupSession(manager, params, "dom_search");
  if (isRpcError(ctxOrErr)) return ctxOrErr;
  const target = await resolveTargetTab(manager, ctxOrErr, params.tab_id, deps.tabsApi);
  if (isRpcError(target)) return target;

  try {
    deps.cdp.trackSessionTab?.(ctxOrErr.sessionId, target.tabId);
    const reply = await deps.cdp.performSearch(target.tabId, params.query, params.max_results);
    return {
      tab_id: target.tabId,
      search_id: reply.searchId ?? -1,
      result_count: reply.resultCount ?? 0,
    };
  } catch (err) {
    return {
      code: "cdp_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function handleDomGetSearchResults(
  manager: SessionManager,
  params: DomGetSearchResultsParams,
  deps: DomSearchDeps = defaultDomSearchDeps(),
): Promise<DomGetSearchResultsResult | RpcError> {
  const ctxOrErr = lookupSession(manager, params, "dom_get_search_results");
  if (isRpcError(ctxOrErr)) return ctxOrErr;
  const target = await resolveTargetTab(manager, ctxOrErr, params.tab_id, deps.tabsApi);
  if (isRpcError(target)) return target;

  try {
    deps.cdp.trackSessionTab?.(ctxOrErr.sessionId, target.tabId);
    const nodeInfos = await deps.cdp.getSearchResults(
      target.tabId,
      params.search_id,
      params.from_index,
      params.to_index,
    );

    const nodes: DomNodeInfo[] = await Promise.all(
      nodeInfos.map(async (nodeInfo) => {
        const id = nodeInfo.nodeId ?? nodeInfo.backendNodeId ?? -1;
        let outer_html: string | undefined;
        try {
          const reply = await deps.cdp.getOuterHTML(
            target.tabId,
            nodeInfo.nodeId,
            nodeInfo.backendNodeId,
          );
          outer_html = reply.outerHTML;
        } catch {
          // outerHTML not available
        }
        return {
          node_id: id,
          outer_html,
        };
      }),
    );

    return {
      tab_id: target.tabId,
      nodes,
    };
  } catch (err) {
    return {
      code: "cdp_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function handleDomDiscardSearchResults(
  manager: SessionManager,
  params: DomDiscardSearchResultsParams,
  deps: DomSearchDeps = defaultDomSearchDeps(),
): Promise<DomDiscardSearchResultsResult | RpcError> {
  const ctxOrErr = lookupSession(manager, params, "dom_discard_search_results");
  if (isRpcError(ctxOrErr)) return ctxOrErr;
  const target = await resolveTargetTab(manager, ctxOrErr, params.tab_id, deps.tabsApi);
  if (isRpcError(target)) return target;

  try {
    deps.cdp.trackSessionTab?.(ctxOrErr.sessionId, target.tabId);
    await deps.cdp.discardSearchResults(target.tabId, params.search_id);
    return { tab_id: target.tabId };
  } catch (err) {
    return {
      code: "cdp_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
