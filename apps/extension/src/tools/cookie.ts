import { ChromiumCdp } from "@/browser-driver/chromium-cdp";
import type { SessionManager } from "@/session-manager/manager";
import type {
  Cookie,
  CookieDeleteParams,
  CookieDeleteResult,
  CookieGetParams,
  CookieGetResult,
  CookieSetParams,
  CookieSetResult,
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

interface CdpCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  size?: number;
  httpOnly?: boolean;
  secure?: boolean;
  session?: boolean;
  sameSite?: string;
  expires?: number;
  priority?: string;
}

interface CdpCookieGetReply {
  cookies?: CdpCookie[];
}

interface CdpCookieSetReply {
  ok?: boolean;
}

interface CdpCookieDeleteReply {
  ok?: boolean;
  deletedCount?: number;
}

// ---------------------------------------------------------------------------
// CDP runner interface
// ---------------------------------------------------------------------------

export interface CookieCdpRunner {
  trackSessionTab?(sessionId: string, tabId: number): void;
  getCookies(tabId: number, url: string | undefined): Promise<CdpCookieGetReply>;
  setCookie(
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
  ): Promise<CdpCookieSetReply>;
  deleteCookie(
    tabId: number,
    name: string,
    domain?: string,
    path?: string,
    url?: string,
  ): Promise<CdpCookieDeleteReply>;
}

export interface CookieDeps {
  cdp: CookieCdpRunner;
  tabsApi: ChromeTabsApi;
}

function defaultCookieDeps(): CookieDeps {
  return {
    cdp: new ChromiumCdp() as unknown as CookieCdpRunner,
    tabsApi: chromeTabsApi,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function cdpCookieToProtoCookie(c: CdpCookie): Cookie {
  return {
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path,
    size: c.size ?? 0,
    http_only: c.httpOnly ?? false,
    secure: c.secure ?? false,
    session: c.session ?? false,
    same_site: c.sameSite ?? "lax",
    expires: c.expires ?? undefined,
    priority: c.priority ?? "",
  };
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export async function handleCookieGet(
  manager: SessionManager,
  params: CookieGetParams,
  deps: CookieDeps = defaultCookieDeps(),
): Promise<CookieGetResult | RpcError> {
  const ctxOrErr = lookupSession(manager, params, "cookie_get");
  if (isRpcError(ctxOrErr)) return ctxOrErr;
  const target = await resolveTargetTab(manager, ctxOrErr, params.tab_id, deps.tabsApi);
  if (isRpcError(target)) return target;

  try {
    deps.cdp.trackSessionTab?.(ctxOrErr.sessionId, target.tabId);
    const reply = await deps.cdp.getCookies(target.tabId, params.url);
    return {
      tab_id: target.tabId,
      cookies: (reply.cookies ?? []).map(cdpCookieToProtoCookie),
    };
  } catch (err) {
    return {
      code: "cdp_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function handleCookieSet(
  manager: SessionManager,
  params: CookieSetParams,
  deps: CookieDeps = defaultCookieDeps(),
): Promise<CookieSetResult | RpcError> {
  const ctxOrErr = lookupSession(manager, params, "cookie_set");
  if (isRpcError(ctxOrErr)) return ctxOrErr;
  const target = await resolveTargetTab(manager, ctxOrErr, params.tab_id, deps.tabsApi);
  if (isRpcError(target)) return target;

  try {
    deps.cdp.trackSessionTab?.(ctxOrErr.sessionId, target.tabId);
    const reply = await deps.cdp.setCookie(target.tabId, {
      name: params.name,
      value: params.value,
      domain: params.domain,
      path: params.path,
      expires: params.expires,
      httpOnly: params.http_only,
      secure: params.secure,
      sameSite: params.same_site,
      priority: params.priority,
    });
    return {
      tab_id: target.tabId,
      ok: reply.ok ?? false,
      error_text: reply.ok ? undefined : "cookie set failed",
    };
  } catch (err) {
    return {
      code: "cdp_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function handleCookieDelete(
  manager: SessionManager,
  params: CookieDeleteParams,
  deps: CookieDeps = defaultCookieDeps(),
): Promise<CookieDeleteResult | RpcError> {
  const ctxOrErr = lookupSession(manager, params, "cookie_delete");
  if (isRpcError(ctxOrErr)) return ctxOrErr;
  const target = await resolveTargetTab(manager, ctxOrErr, params.tab_id, deps.tabsApi);
  if (isRpcError(target)) return target;

  try {
    deps.cdp.trackSessionTab?.(ctxOrErr.sessionId, target.tabId);
    const reply = await deps.cdp.deleteCookie(
      target.tabId,
      params.name,
      params.domain,
      params.path,
      params.url,
    );
    return {
      tab_id: target.tabId,
      deleted_count: reply.deletedCount ?? 0,
      error_text: reply.ok ? undefined : "cookie delete failed",
    };
  } catch (err) {
    return {
      code: "cdp_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
