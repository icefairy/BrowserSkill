//! `bsk network-body` — fetch a request or response body for a network entry.

use std::path::PathBuf;

use anyhow::Context;
use bsk_protocol::Method;
use bsk_protocol::tools::{NetworkBodyParams, NetworkBodyResult, NetworkBodyType};
use clap::Args;

use crate::cli::TOOL_IPC_TIMEOUT;
use crate::cli::ensure_daemon::ensure_daemon;
use crate::cli::error::{CliError, Format};

#[derive(Debug, Clone, Args)]
pub struct NetworkBodyArgs {
    /// Session id (must be active).
    #[arg(long)]
    pub session: String,

    /// Target tab. Defaults to the Agent Window's active tab.
    #[arg(long = "tab-id")]
    pub tab_id: Option<i64>,

    /// CDP `requestId` from a `tool.network` entry.
    #[arg(long = "request-id")]
    pub request_id: String,

    /// Which body to fetch: "response" or "request".
    #[arg(long, value_enum, default_value = "response")]
    pub body_type: BodyType,

    /// Maximum characters to return. If the body is longer, it is truncated.
    #[arg(long = "max-chars", value_parser = clap::value_parser!(u32).range(1..))]
    pub max_chars: Option<u32>,
}

#[derive(Debug, Clone, clap::ValueEnum, PartialEq, Eq)]
#[clap(rename_all = "lowercase")]
pub enum BodyType {
    Response,
    Request,
}

pub fn dispatch(args: NetworkBodyArgs, format: Format) -> Result<(), CliError> {
    let info = ensure_daemon().context("ensure daemon is running")?;
    run(info.sock_path, args, format)
}

fn run(sock: PathBuf, args: NetworkBodyArgs, format: Format) -> Result<(), CliError> {
    let params = NetworkBodyParams {
        session_id: args.session,
        tab_id: args.tab_id,
        request_id: args.request_id,
        body_type: match args.body_type {
            BodyType::Response => NetworkBodyType::Response,
            BodyType::Request => NetworkBodyType::Request,
        },
        max_chars: args.max_chars,
    };
    let reply: NetworkBodyResult = call(sock, params)?;
    render(&reply, format)
}

fn call(sock: PathBuf, params: NetworkBodyParams) -> Result<NetworkBodyResult, CliError> {
    crate::cli::business_rpc::call::<NetworkBodyParams, NetworkBodyResult>(
        sock,
        "network_body",
        Method::ToolNetworkBody,
        Some(params),
        TOOL_IPC_TIMEOUT,
    )
}

fn render(reply: &NetworkBodyResult, format: Format) -> Result<(), CliError> {
    match format {
        Format::Json => {
            let json = serde_json::to_string_pretty(reply)
                .map_err(|e| CliError::Local(anyhow::anyhow!(e)))?;
            println!("{json}");
        }
        Format::Human => {
            if let Some(err) = &reply.error_text {
                println!("error: {err}");
            } else {
                if reply.text.is_empty() {
                    println!("(empty body)");
                } else {
                    println!("{}", reply.text);
                }
                let meta = vec![
                    Some(format!("bytes: {}", reply.byte_size)),
                    reply.mime_type.as_ref().map(|m| format!("mime: {m}")),
                    if reply.truncated {
                        Some("truncated: true".to_string())
                    } else {
                        None
                    },
                ]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>();
                if !meta.is_empty() {
                    println!("({})", meta.join(", "));
                }
            }
        }
    }
    Ok(())
}
