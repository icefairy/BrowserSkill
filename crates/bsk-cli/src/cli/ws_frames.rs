//! `bsk ws-frames` — capture WebSocket frames sent/received on a tab.

use std::path::PathBuf;

use anyhow::Context;
use bsk_protocol::Method;
use bsk_protocol::tools::{WsFramesParams, WsFramesResult};
use clap::Args;

use crate::cli::TOOL_IPC_TIMEOUT;
use crate::cli::ensure_daemon::ensure_daemon;
use crate::cli::error::{CliError, Format};

#[derive(Debug, Clone, Args)]
pub struct WsFramesArgs {
    /// Session id (must be active).
    #[arg(long)]
    pub session: String,

    /// Target tab. Defaults to the Agent Window's active tab.
    #[arg(long = "tab-id")]
    pub tab_id: Option<i64>,

    /// Return frames with sequence > this cursor.
    #[arg(long)]
    pub since: Option<u64>,

    /// Maximum number of frames to return. Defaults to 50; extension caps at 200.
    #[arg(long, value_parser = clap::value_parser!(u32).range(1..))]
    pub limit: Option<u32>,

    /// Maximum characters per frame text. Defaults to 1000; extension caps at 4096.
    #[arg(long = "max-text-chars", value_parser = clap::value_parser!(u32).range(1..))]
    pub max_text_chars: Option<u32>,

    /// Only return frames for this URL (prefix match).
    #[arg(long)]
    pub url: Option<String>,
}

pub fn dispatch(args: WsFramesArgs, format: Format) -> Result<(), CliError> {
    let info = ensure_daemon().context("ensure daemon is running")?;
    run(info.sock_path, args, format)
}

fn run(sock: PathBuf, args: WsFramesArgs, format: Format) -> Result<(), CliError> {
    let params = WsFramesParams {
        session_id: args.session,
        tab_id: args.tab_id,
        since: args.since,
        limit: args.limit,
        max_text_chars: args.max_text_chars,
        url: args.url,
    };
    let reply: WsFramesResult = call(sock, params)?;
    render(&reply, format)
}

fn call(sock: PathBuf, params: WsFramesParams) -> Result<WsFramesResult, CliError> {
    crate::cli::business_rpc::call::<WsFramesParams, WsFramesResult>(
        sock,
        "ws_frames",
        Method::ToolWsFrames,
        Some(params),
        TOOL_IPC_TIMEOUT,
    )
}

fn render(reply: &WsFramesResult, format: Format) -> Result<(), CliError> {
    match format {
        Format::Json => {
            let json = serde_json::to_string_pretty(reply)
                .map_err(|e| CliError::Local(anyhow::anyhow!(e)))?;
            println!("{json}");
        }
        Format::Human => {
            if reply.frames.is_empty() {
                println!("(no WebSocket frames captured)");
            } else {
                for frame in &reply.frames {
                    let dir = match frame.direction {
                        bsk_protocol::tools::WsFrameDirection::Sent => "→",
                        bsk_protocol::tools::WsFrameDirection::Received => "←",
                    };
                    let op = match frame.opcode {
                        bsk_protocol::tools::WsFrameOpcode::Text => "text",
                        bsk_protocol::tools::WsFrameOpcode::Binary => "bin",
                        bsk_protocol::tools::WsFrameOpcode::Close => "close",
                        bsk_protocol::tools::WsFrameOpcode::Ping => "ping",
                        bsk_protocol::tools::WsFrameOpcode::Pong => "pong",
                    };
                    let url = frame.url.as_deref().unwrap_or("(ws)");
                    let close_info = match (&frame.close_code, &frame.close_reason) {
                        (Some(code), Some(reason)) => format!(" close={code} \"{reason}\""),
                        (Some(code), None) => format!(" close={code}"),
                        _ => String::new(),
                    };
                    println!(
                        "#{} {dir} [{op}] {url} {}{close_info}",
                        frame.sequence,
                        truncate(&frame.text, 80)
                    );
                }
            }
            if reply.truncated {
                eprintln!(
                    "warning: output truncated (next_since={}). Use --since / --limit to request more.",
                    reply.next_since
                );
            }
        }
    }
    Ok(())
}

fn truncate(text: &str, max: usize) -> String {
    if text.len() <= max {
        text.to_string()
    } else {
        format!("{}…", &text[..max])
    }
}
