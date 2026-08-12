//! `bsk event-listeners` — list event listeners on a DOM element.

use std::path::PathBuf;

use anyhow::Context;
use bsk_protocol::Method;
use bsk_protocol::tools::{EventListenersParams, EventListenersResult};
use clap::Args;

use crate::cli::TOOL_IPC_TIMEOUT;
use crate::cli::ensure_daemon::ensure_daemon;
use crate::cli::error::{CliError, Format};

#[derive(Debug, Clone, Args)]
pub struct EventListenersArgs {
    /// Session id (must be active).
    #[arg(long)]
    pub session: String,

    /// Target tab. Defaults to the Agent Window's active tab.
    #[arg(long = "tab-id")]
    pub tab_id: Option<i64>,

    /// Snapshot ref (e.g. "@e3") to query listeners for.
    #[arg(long = "ref")]
    pub ref_: Option<String>,

    /// CSS selector (alternative to ref).
    #[arg(long)]
    pub selector: Option<String>,

    /// Filter by event type (e.g. "click", "keydown").
    #[arg(long)]
    pub event_type: Option<String>,
}

pub fn dispatch(args: EventListenersArgs, format: Format) -> Result<(), CliError> {
    let info = ensure_daemon().context("ensure daemon is running")?;
    run(info.sock_path, args, format)
}

fn run(sock: PathBuf, args: EventListenersArgs, format: Format) -> Result<(), CliError> {
    let params = EventListenersParams {
        session_id: args.session,
        tab_id: args.tab_id,
        ref_: args.ref_,
        selector: args.selector,
        event_type: args.event_type,
    };
    let reply: EventListenersResult = call(sock, params)?;
    render(&reply, format)
}

fn call(sock: PathBuf, params: EventListenersParams) -> Result<EventListenersResult, CliError> {
    crate::cli::business_rpc::call::<EventListenersParams, EventListenersResult>(
        sock,
        "event_listeners",
        Method::ToolEventListeners,
        Some(params),
        TOOL_IPC_TIMEOUT,
    )
}

fn render(reply: &EventListenersResult, format: Format) -> Result<(), CliError> {
    match format {
        Format::Json => {
            let json = serde_json::to_string_pretty(reply)
                .map_err(|e| CliError::Local(anyhow::anyhow!(e)))?;
            println!("{json}");
        }
        Format::Human => {
            if reply.listeners.is_empty() {
                println!("(no event listeners found)");
            } else {
                println!("{} listener(s):", reply.listeners.len());
                for l in &reply.listeners {
                    let loc = match (&l.url, l.line, l.column) {
                        (Some(u), Some(line), Some(col)) => format!("{}:{}:{}", u, line, col),
                        (Some(u), Some(line), None) => format!("{}:{}", u, line),
                        (Some(u), None, None) => u.clone(),
                        _ => "(unknown)".to_string(),
                    };
                    let capture = if l.capture { "+capture" } else { "" };
                    let inline = if l.is_inline { " inline" } else { "" };
                    println!(
                        "  {event_type}{cap}{inline} @ {loc} — {desc}",
                        event_type = l.event_type,
                        cap = capture,
                        inline = inline,
                        loc = loc,
                        desc = l.description.as_deref().unwrap_or("(anonymous)")
                    );
                }
            }
        }
    }
    Ok(())
}
