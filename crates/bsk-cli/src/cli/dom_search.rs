//! `bsk dom-search` — search DOM for text/substring.

use std::path::PathBuf;

use anyhow::Context;
use bsk_protocol::Method;
use bsk_protocol::tools::{DomSearchParams, DomSearchResult};
use clap::Args;

use crate::cli::TOOL_IPC_TIMEOUT;
use crate::cli::ensure_daemon::ensure_daemon;
use crate::cli::error::{CliError, Format};

#[derive(Debug, Clone, Args)]
pub struct DomSearchArgs {
    /// Session id (must be active).
    #[arg(long)]
    pub session: String,
    /// Target tab. Defaults to the Agent Window's active tab.
    #[arg(long = "tab-id")]
    pub tab_id: Option<i64>,
    /// Substring to search for in the DOM.
    pub query: String,
    /// Maximum results to return. Defaults to 100; extension caps at 1000.
    #[arg(long, value_parser = clap::value_parser!(u32).range(1..))]
    pub max_results: Option<u32>,
}

pub fn dispatch(args: DomSearchArgs, format: Format) -> Result<(), CliError> {
    let info = ensure_daemon().context("ensure daemon is running")?;
    run(info.sock_path, args, format)
}

fn run(sock: PathBuf, args: DomSearchArgs, format: Format) -> Result<(), CliError> {
    let params = DomSearchParams {
        session_id: args.session,
        tab_id: args.tab_id,
        query: args.query,
        max_results: args.max_results.unwrap_or(100),
    };
    let reply: DomSearchResult = call(sock, params, Method::ToolDomSearch, "dom_search")?;
    render(&reply, format)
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

fn render(reply: &DomSearchResult, format: Format) -> Result<(), CliError> {
    match format {
        Format::Json => {
            let json = serde_json::to_string_pretty(reply)
                .map_err(|e| CliError::Local(anyhow::anyhow!(e)))?;
            println!("{json}");
        }
        Format::Human => {
            println!(
                "search_id={}: found {} result(s) (use --search-id to fetch results)",
                reply.search_id, reply.result_count
            );
        }
    }
    Ok(())
}
