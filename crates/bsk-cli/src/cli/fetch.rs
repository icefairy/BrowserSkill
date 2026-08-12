//! `bsk fetch` — intercept, modify, and control network requests.

use std::path::PathBuf;

use anyhow::Context;
use bsk_protocol::Method;
use bsk_protocol::tools::{
    FetchContinueRequestParams, FetchContinueRequestResult, FetchDisableParams,
    FetchDisableResult, FetchEnableParams, FetchEnableResult, FetchFailRequestParams,
    FetchFailRequestResult, FetchFulfillRequestParams, FetchFulfillRequestResult, FetchPattern, FetchPatternMode,
    FetchRequestStage,
};
use clap::{Args, Subcommand, ValueEnum};

use crate::cli::TOOL_IPC_TIMEOUT;
use crate::cli::ensure_daemon::ensure_daemon;
use crate::cli::error::{CliError, Format};

#[derive(Debug, Clone, Args)]
pub struct FetchArgs {
    #[command(subcommand)]
    pub cmd: FetchCmd,
}

#[derive(Debug, Clone, Subcommand)]
pub enum FetchCmd {
    /// Enable request interception.
    Enable(EnableArgs),
    /// Disable request interception.
    Disable(DisableArgs),
    /// Continue a paused request.
    #[command(name = "continue")]
    Continue(ContinueArgs),
    /// Reply to a paused request with a custom response.
    Fulfill(FulfillArgs),
    /// Fail a paused request with an error.
    Fail(FailArgs),
}

#[derive(Debug, Clone, Args)]
pub struct EnableArgs {
    #[arg(long)]
    pub session: String,
    #[arg(long = "tab-id")]
    pub tab_id: Option<i64>,
    /// URL pattern to intercept (repeatable).
    #[arg(long)]
    pub url_pattern: Option<Vec<String>>,
    /// Match mode: exact, glob, or regex (applies to all --url-pattern).
    #[arg(long, value_enum, default_value = "glob")]
    pub mode: PatternMode,
    /// Stage to intercept: request or response.
    #[arg(long, value_enum, default_value = "request")]
    pub stage: FetchStage,
}

#[derive(Debug, Clone, ValueEnum)]
#[clap(rename_all = "lowercase")]
pub enum PatternMode {
    Exact,
    Glob,
    Regex,
}

#[derive(Debug, Clone, ValueEnum)]
#[clap(rename_all = "lowercase")]
pub enum FetchStage {
    Request,
    Response,
}

#[derive(Debug, Clone, Args)]
pub struct DisableArgs {
    #[arg(long)]
    pub session: String,
    #[arg(long = "tab-id")]
    pub tab_id: Option<i64>,
}

#[derive(Debug, Clone, Args)]
pub struct ContinueArgs {
    #[arg(long)]
    pub session: String,
    #[arg(long = "tab-id")]
    pub tab_id: Option<i64>,
    #[arg(long = "request-id")]
    pub request_id: String,
    #[arg(long)]
    pub method: Option<String>,
    #[arg(long)]
    pub url: Option<String>,
    #[arg(long)]
    pub post_data: Option<String>,
}

#[derive(Debug, Clone, Args)]
pub struct FulfillArgs {
    #[arg(long)]
    pub session: String,
    #[arg(long = "tab-id")]
    pub tab_id: Option<i64>,
    #[arg(long = "request-id")]
    pub request_id: String,
    #[arg(long)]
    pub response_code: Option<u32>,
    #[arg(long)]
    pub response_phrase: Option<String>,
    #[arg(long)]
    pub body: Option<String>,
}

#[derive(Debug, Clone, Args)]
pub struct FailArgs {
    #[arg(long)]
    pub session: String,
    #[arg(long = "tab-id")]
    pub tab_id: Option<i64>,
    #[arg(long = "request-id")]
    pub request_id: String,
    #[arg(long)]
    pub error_reason: FetchErrorReason,
}

#[derive(Debug, Clone, ValueEnum)]
#[clap(rename_all = "snake_case")]
pub enum FetchErrorReason {
    Aborted,
    AccessDenied,
    AddressUnreachable,
    BlockedByClient,
    BlockedByResponse,
    ConnectionAborted,
    ConnectionClosed,
    ConnectionFailed,
    ConnectionReset,
    InternetDisconnected,
    NameNotResolved,
    TimedOut,
}

pub fn dispatch(args: FetchArgs, format: Format) -> Result<(), CliError> {
    let info = ensure_daemon().context("ensure daemon is running")?;
    run(info.sock_path, args.cmd, format)
}

fn run(sock: PathBuf, cmd: FetchCmd, format: Format) -> Result<(), CliError> {
    match cmd {
        FetchCmd::Enable(args) => run_enable(sock, args, format),
        FetchCmd::Disable(args) => run_disable(sock, args, format),
        FetchCmd::Continue(args) => run_continue(sock, args, format),
        FetchCmd::Fulfill(args) => run_fulfill(sock, args, format),
        FetchCmd::Fail(args) => run_fail(sock, args, format),
    }
}

fn run_enable(sock: PathBuf, args: EnableArgs, format: Format) -> Result<(), CliError> {
    let patterns = args
        .url_pattern
        .map(|urls| {
            urls.into_iter()
                .map(|url| FetchPattern {
                    url,
                    url_match_mode: Some(match args.mode {
                        PatternMode::Exact => FetchPatternMode::Exact,
                        PatternMode::Glob => FetchPatternMode::Glob,
                        PatternMode::Regex => FetchPatternMode::Regex,
                    }),
                    request_stage: Some(match args.stage {
                        FetchStage::Request => FetchRequestStage::Request,
                        FetchStage::Response => FetchRequestStage::Response,
                    }),
                })
                .collect()
        })
        .or_else(|| Some(vec![FetchPattern {
            url: String::new(),
            url_match_mode: Some(match args.mode {
                PatternMode::Exact => FetchPatternMode::Exact,
                PatternMode::Glob => FetchPatternMode::Glob,
                PatternMode::Regex => FetchPatternMode::Regex,
            }),
            request_stage: Some(match args.stage {
                FetchStage::Request => FetchRequestStage::Request,
                FetchStage::Response => FetchRequestStage::Response,
            }),
        }]));

    let params = FetchEnableParams {
        session_id: args.session,
        tab_id: args.tab_id,
        patterns,
    };
    let reply: FetchEnableResult = call(sock, params, Method::ToolFetchEnable, "fetch_enable")?;
    render_bool(&reply, format)
}

fn run_disable(sock: PathBuf, args: DisableArgs, format: Format) -> Result<(), CliError> {
    let params = FetchDisableParams {
        session_id: args.session,
        tab_id: args.tab_id,
    };
    let reply: FetchDisableResult = call(sock, params, Method::ToolFetchDisable, "fetch_disable")?;
    render_ok(&reply, format)
}

fn run_continue(sock: PathBuf, args: ContinueArgs, format: Format) -> Result<(), CliError> {
    let params = FetchContinueRequestParams {
        session_id: args.session,
        tab_id: args.tab_id,
        request_id: args.request_id,
        method: args.method,
        url: args.url,
        headers: None,
        post_data: args.post_data,
    };
    let reply: FetchContinueRequestResult =
        call(sock, params, Method::ToolFetchContinueRequest, "fetch_continue")?;
    render_ok(&reply, format)
}

fn run_fulfill(sock: PathBuf, args: FulfillArgs, format: Format) -> Result<(), CliError> {
    let params = FetchFulfillRequestParams {
        session_id: args.session,
        tab_id: args.tab_id,
        request_id: args.request_id,
        response_code: args.response_code,
        response_phrase: args.response_phrase,
        headers: None,
        body: args.body,
    };
    let reply: FetchFulfillRequestResult =
        call(sock, params, Method::ToolFetchFulfillRequest, "fetch_fulfill")?;
    render_ok(&reply, format)
}

fn run_fail(sock: PathBuf, args: FailArgs, format: Format) -> Result<(), CliError> {
    let params = FetchFailRequestParams {
        session_id: args.session,
        tab_id: args.tab_id,
        request_id: args.request_id,
        error_reason: match args.error_reason {
            FetchErrorReason::Aborted => bsk_protocol::tools::FetchErrorReason::Aborted,
            FetchErrorReason::AccessDenied => bsk_protocol::tools::FetchErrorReason::AccessDenied,
            FetchErrorReason::AddressUnreachable => {
                bsk_protocol::tools::FetchErrorReason::AddressUnreachable
            }
            FetchErrorReason::BlockedByClient => {
                bsk_protocol::tools::FetchErrorReason::BlockedByClient
            }
            FetchErrorReason::BlockedByResponse => {
                bsk_protocol::tools::FetchErrorReason::BlockedByResponse
            }
            FetchErrorReason::ConnectionAborted => {
                bsk_protocol::tools::FetchErrorReason::ConnectionAborted
            }
            FetchErrorReason::ConnectionClosed => {
                bsk_protocol::tools::FetchErrorReason::ConnectionClosed
            }
            FetchErrorReason::ConnectionFailed => {
                bsk_protocol::tools::FetchErrorReason::ConnectionFailed
            }
            FetchErrorReason::ConnectionReset => {
                bsk_protocol::tools::FetchErrorReason::ConnectionReset
            }
            FetchErrorReason::InternetDisconnected => {
                bsk_protocol::tools::FetchErrorReason::InternetDisconnected
            }
            FetchErrorReason::NameNotResolved => {
                bsk_protocol::tools::FetchErrorReason::NameNotResolved
            }
            FetchErrorReason::TimedOut => bsk_protocol::tools::FetchErrorReason::TimedOut,
        },
    };
    let reply: FetchFailRequestResult =
        call(sock, params, Method::ToolFetchFailRequest, "fetch_fail")?;
    render_ok(&reply, format)
}

fn call<P, R>(
    sock: PathBuf,
    params: P,
    method: Method,
    rpc_id_prefix: &str,
) -> Result<R, CliError>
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

fn render_bool(reply: &FetchEnableResult, format: Format) -> Result<(), CliError> {
    match format {
        Format::Json => {
            let json = serde_json::to_string_pretty(reply)
                .map_err(|e| CliError::Local(anyhow::anyhow!(e)))?;
            println!("{json}");
        }
        Format::Human => {
            if reply.enabled {
                println!("fetch interception enabled on tab {}", reply.tab_id);
            } else {
                println!("fetch interception NOT enabled on tab {}", reply.tab_id);
            }
        }
    }
    Ok(())
}

fn render_ok<R: serde::Serialize>(reply: &R, format: Format) -> Result<(), CliError> {
    match format {
        Format::Json => {
            let json = serde_json::to_string_pretty(reply)
                .map_err(|e| CliError::Local(anyhow::anyhow!(e)))?;
            println!("{json}");
        }
        Format::Human => {
            if let Some(tab_id) = extract_tab_id(reply) {
                println!("ok (tab {})", tab_id);
            } else {
                println!("ok");
            }
        }
    }
    Ok(())
}

fn extract_tab_id<R: serde::Serialize>(reply: &R) -> Option<i64> {
    let val = serde_json::to_value(reply).ok()?;
    val.get("tab_id").and_then(|v| v.as_i64())
}