import { ChromiumCdp } from "@/browser-driver/chromium-cdp";
import type { SessionManager } from "@/session-manager/manager";
import type {
  NetworkBodyParams,
  NetworkBodyResult,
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

interface CdpBodyReply {
  body?: string;
  base64Encoded?: boolean;
}

interface CdpPostDataReply {
  postData?: string;
  base64Encoded?: boolean;
  error?: string;
}

// ---------------------------------------------------------------------------
// CDP runner interface
// ---------------------------------------------------------------------------

export interface NetworkBodyCdpRunner {
  trackSessionTab?(sessionId: string, tabId: number): void;
  getResponseBody(
    tabId: number,
    requestId: string,
  ): Promise<CdpBodyReply>;
  getRequestPostData(
    tabId: number,
    requestId: string,
  ): Promise<CdpPostDataReply>;
}

export interface NetworkBodyDeps {
  cdp: NetworkBodyCdpRunner;
  tabsApi: ChromeTabsApi;
}

function defaultNetworkBodyDeps(): NetworkBodyDeps {
  return {
    cdp: new ChromiumCdp() as unknown as NetworkBodyCdpRunner,
    tabsApi: chromeTabsApi,
  };
}

// ---------------------------------------------------------------------------
// Helper: decode CDP response body
// ---------------------------------------------------------------------------

function decodeBody(body: string, base64Encoded: boolean | undefined): string {
  try {
    if (base64Encoded) {
      // atob is available in MV3 service workers.
      return new TextDecoder("utf-8", { fatal: false }).decode(
        Uint8Array.from(atob(body), (c) => c.charCodeAt(0)),
      );
    }
    return body;
  } catch {
    return body;
  }
}

function applyMaxChars(
  text: string,
  maxChars: number | undefined,
): { text: string; truncated: boolean; byteSize: number } {
  const encoder = new TextEncoder();
  const rawBytes = encoder.encode(text).length;
  if (maxChars !== undefined && text.length > maxChars) {
    return { text: text.slice(0, maxChars), truncated: true, byteSize: rawBytes };
  }
  return { text, truncated: false, byteSize: rawBytes };
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export async function handleNetworkBody(
  manager: SessionManager,
  params: NetworkBodyParams,
  deps: NetworkBodyDeps = defaultNetworkBodyDeps(),
): Promise<NetworkBodyResult | RpcError> {
  const ctxOrErr = lookupSession(manager, params, "network_body");
  if (isRpcError(ctxOrErr)) return ctxOrErr;
  const target = await resolveTargetTab(
    manager,
    ctxOrErr,
    params.tab_id,
    deps.tabsApi,
  );
  if (isRpcError(target)) return target;

  try {
    deps.cdp.trackSessionTab?.(ctxOrErr.sessionId, target.tabId);

    let raw: string;
    let errorText: string | undefined;

    if (params.body_type === "response") {
      const reply = await deps.cdp.getResponseBody(target.tabId, params.request_id);
      if (!reply.body && !reply.base64Encoded) {
        return {
          tab_id: target.tabId,
          text: "",
          truncated: false,
          byte_size: 0,
          mime_type: undefined,
          error_text: "response body not available",
        };
      }
      raw = decodeBody(reply.body ?? "", reply.base64Encoded);
    } else {
      const reply = await deps.cdp.getRequestPostData(
        target.tabId,
        params.request_id,
      );
      if (reply.error) {
        return {
          tab_id: target.tabId,
          text: "",
          truncated: false,
          byte_size: 0,
          mime_type: undefined,
          error_text: reply.error,
        };
      }
      if (!reply.postData && !reply.base64Encoded) {
        return {
          tab_id: target.tabId,
          text: "",
          truncated: false,
          byte_size: 0,
          mime_type: undefined,
          error_text: "request body not available",
        };
      }
      raw = decodeBody(reply.postData ?? "", reply.base64Encoded);
    }

    const { text, truncated, byteSize } = applyMaxChars(raw, params.max_chars);

    return {
      tab_id: target.tabId,
      text,
      truncated,
      byte_size: byteSize,
      mime_type: undefined,
      error_text: errorText,
    };
  } catch (err) {
    return {
      code: "cdp_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}