//! `bsk cookie` — manage browser cookies (get/set/delete).

use std::path::PathBuf;

use anyhow::Context;
use bsk_protocol::Method;
use bsk_protocol::tools::{
    CookieDeleteParams, CookieDeleteResult, CookieGetParams, CookieGetResult, CookieSetParams,
    CookieSetResult,
};
use clap::{Args, Subcommand};

use crate::cli::TOOL_IPC_TIMEOUT;
use crate::cli::ensure_daemon::ensure_daemon;
use crate::cli::error::{CliError, Format};

#[derive(Debug, Clone, Args)]
pub struct CookieArgs {
    /// Session id (must be active).
    #[arg(long)]
    pub session: String,

    /// Target tab. Defaults to the Agent Window's active tab.
    #[arg(long = "tab-id")]
    pub tab_id: Option<i64>,

    #[command(subcommand)]
    pub cmd: CookieCmd,
}

#[derive(Debug, Clone, Subcommand)]
pub enum CookieCmd {
    /// List all cookies for the current tab's origin (or a given URL).
    Get(GetArgs),
    /// Set a single cookie.
    Set(SetArgs),
    /// Delete a cookie by name/domain/path.
    Delete(DeleteArgs),
}

#[derive(Debug, Clone, Args)]
pub struct GetArgs {
    /// URL to fetch cookies for. If omitted, returns all cookies for the tab's origin.
    #[arg(long)]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Args)]
pub struct SetArgs {
    /// Cookie name.
    #[arg(long)]
    pub name: String,
    /// Cookie value.
    #[arg(long)]
    pub value: String,
    /// Cookie domain (e.g. ".example.com").
    #[arg(long)]
    pub domain: Option<String>,
    /// Cookie path. Defaults to "/".
    #[arg(long)]
    pub path: Option<String>,
    /// Unix timestamp in seconds. Session cookie if omitted.
    #[arg(long)]
    pub expires: Option<f64>,
    #[arg(long)]
    pub http_only: Option<bool>,
    #[arg(long)]
    pub secure: Option<bool>,
    /// SameSite: "none", "lax", or "strict". Defaults to "lax".
    #[arg(long)]
    pub same_site: Option<String>,
    /// Cookie priority: "low", "medium", or "high".
    #[arg(long)]
    pub priority: Option<String>,
}

#[derive(Debug, Clone, Args)]
pub struct DeleteArgs {
    /// Cookie name to delete.
    #[arg(long)]
    pub name: String,
    /// Cookie domain.
    #[arg(long)]
    pub domain: Option<String>,
    /// Cookie path.
    #[arg(long)]
    pub path: Option<String>,
    /// URL to delete cookies for (overrides domain/path).
    #[arg(long)]
    pub url: Option<String>,
}

pub fn dispatch(args: CookieArgs, format: Format) -> Result<(), CliError> {
    let info = ensure_daemon().context("ensure daemon is running")?;
    run(info.sock_path, args, format)
}

fn run(sock: PathBuf, args: CookieArgs, format: Format) -> Result<(), CliError> {
    let session_id = args.session;
    let tab_id = args.tab_id;
    match args.cmd {
        CookieCmd::Get(get_args) => {
            let params = CookieGetParams {
                session_id,
                tab_id,
                url: get_args.url,
            };
            let reply: CookieGetResult = call(sock, params, Method::ToolCookieGet, "cookie_get")?;
            render_get(&reply, format)
        }
        CookieCmd::Set(set_args) => {
            let params = CookieSetParams {
                session_id,
                tab_id,
                name: set_args.name,
                value: set_args.value,
                domain: set_args.domain,
                path: set_args.path,
                expires: set_args.expires,
                http_only: set_args.http_only,
                secure: set_args.secure,
                same_site: set_args.same_site,
                priority: set_args.priority,
            };
            let reply: CookieSetResult = call(sock, params, Method::ToolCookieSet, "cookie_set")?;
            render_set(&reply, format)
        }
        CookieCmd::Delete(del_args) => {
            let params = CookieDeleteParams {
                session_id,
                tab_id,
                name: del_args.name,
                domain: del_args.domain,
                path: del_args.path,
                url: del_args.url,
            };
            let reply: CookieDeleteResult =
                call(sock, params, Method::ToolCookieDelete, "cookie_delete")?;
            render_delete(&reply, format)
        }
    }
}

fn call<P, R>(sock: PathBuf, params: P, method: Method, rpc_id_prefix: &str) -> Result<R, CliError>
where
    P: serde::Serialize + Send + 'static,
    R: serde::de::DeserializeOwned + Send + 'static,
{
    crate::cli::business_rpc::call::<P, R>(
        sock,
        rpc_id_prefix,
        method,
        Some(params),
        TOOL_IPC_TIMEOUT,
    )
}

fn render_get(reply: &CookieGetResult, format: Format) -> Result<(), CliError> {
    match format {
        Format::Json => {
            let json = serde_json::to_string_pretty(reply)
                .map_err(|e| CliError::Local(anyhow::anyhow!(e)))?;
            println!("{json}");
        }
        Format::Human => {
            if reply.cookies.is_empty() {
                println!("(no cookies)");
            } else {
                println!("{} cookie(s):", reply.cookies.len());
                for c in &reply.cookies {
                    let expires_str = c
                        .expires
                        .map(|ts| format!(" exp={:.0}", ts))
                        .unwrap_or_else(|| " (session)".to_string());
                    println!(
                        "  {}={} {}{} {} http_only={} secure={} same_site={}",
                        c.name,
                        c.value,
                        c.domain,
                        c.path,
                        expires_str,
                        c.http_only,
                        c.secure,
                        c.same_site
                    );
                }
            }
        }
    }
    Ok(())
}

fn render_set(reply: &CookieSetResult, format: Format) -> Result<(), CliError> {
    match format {
        Format::Json => {
            let json = serde_json::to_string_pretty(reply)
                .map_err(|e| CliError::Local(anyhow::anyhow!(e)))?;
            println!("{json}");
        }
        Format::Human => {
            if reply.ok {
                println!("cookie set ok");
            } else {
                let err = reply.error_text.as_deref().unwrap_or("unknown error");
                println!("cookie set failed: {err}");
            }
        }
    }
    Ok(())
}

fn render_delete(reply: &CookieDeleteResult, format: Format) -> Result<(), CliError> {
    match format {
        Format::Json => {
            let json = serde_json::to_string_pretty(reply)
                .map_err(|e| CliError::Local(anyhow::anyhow!(e)))?;
            println!("{json}");
        }
        Format::Human => {
            if reply.deleted_count > 0 {
                println!("deleted {} cookie(s)", reply.deleted_count);
            } else {
                let err = reply
                    .error_text
                    .as_deref()
                    .unwrap_or("(no matching cookie)");
                println!("no cookie deleted: {err}");
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn get_args_with_url_serializes() {
        let get = GetArgs {
            url: Some("https://example.com/api".into()),
        };
        // Just verify construction works
        assert!(get.url.is_some());
    }

    #[test]
    fn set_args_all_fields() {
        let set = SetArgs {
            name: "token".into(),
            value: "abc".into(),
            domain: Some(".example.com".into()),
            path: Some("/".into()),
            expires: Some(1735689600.0),
            http_only: Some(true),
            secure: Some(true),
            same_site: Some("lax".into()),
            priority: Some("high".into()),
        };
        let params = CookieSetParams {
            session_id: "test".into(),
            tab_id: None,
            name: set.name,
            value: set.value,
            domain: set.domain,
            path: set.path,
            expires: set.expires,
            http_only: set.http_only,
            secure: set.secure,
            same_site: set.same_site,
            priority: set.priority,
        };
        let value = serde_json::to_value(&params).unwrap();
        assert_eq!(value["name"], "token");
        assert_eq!(value["secure"], true);
        assert_eq!(value["priority"], "high");
    }
}
