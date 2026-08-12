//! `tool.fetch` — intercept, modify, and control network requests
//! via CDP `Fetch.*` domain.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// What to intercept: requests only, responses only, or both.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum FetchType {
    Request,
    Response,
}

/// Match pattern for URL-based interception.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum FetchPatternMode {
    /// Exact URL match.
    Exact,
    /// Glob-style pattern (e.g. `*.js`).
    Glob,
    /// Regex pattern.
    Regex,
}

/// A single URL match pattern for request interception.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FetchPattern {
    /// URL pattern to match (e.g. `"https://example.com/api/*"`).
    pub url: String,
    /// Match mode.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url_match_mode: Option<FetchPatternMode>,
    /// Which fetch type to intercept. Defaults to Request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_stage: Option<FetchRequestStage>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum FetchRequestStage {
    Request,
    Response,
}

/// Headers as key-value pairs.
pub type FetchHeaders = Vec<FetchHeader>;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FetchHeader {
    pub name: String,
    pub value: String,
}

/// Enable request interception.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FetchEnableParams {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    /// URL patterns to intercept. Empty means intercept all.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub patterns: Option<Vec<FetchPattern>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FetchEnableResult {
    pub tab_id: i64,
    /// Whether interception was enabled successfully.
    pub enabled: bool,
}

/// Disable request interception.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FetchDisableParams {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FetchDisableResult {
    pub tab_id: i64,
}

/// A request currently paused by interception.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FetchPausedRequest {
    /// CDP request ID.
    pub request_id: String,
    /// Request method (GET, POST, etc.).
    pub method: String,
    /// Request URL.
    pub url: String,
    /// Request headers.
    pub headers: FetchHeaders,
    /// Request POST body (for POST/PUT/PATCH).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub post_data: Option<String>,
    /// Whether the request has a POST body.
    pub has_post_data: bool,
}

/// List all currently paused requests.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FetchListPausedParams {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FetchListPausedResult {
    pub tab_id: i64,
    pub paused_requests: Vec<FetchPausedRequest>,
}

/// Continue a paused request.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FetchContinueRequestParams {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    /// CDP request ID to continue.
    pub request_id: String,
    /// Override request method.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    /// Override request URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// Override request headers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub headers: Option<FetchHeaders>,
    /// Override POST body.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub post_data: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FetchContinueRequestResult {
    pub tab_id: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_text: Option<String>,
}

/// Fulfill a paused request with a custom response.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FetchFulfillRequestParams {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    /// CDP request ID to fulfill.
    pub request_id: String,
    /// HTTP status code. Defaults to 200.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub response_code: Option<u32>,
    /// HTTP status text (e.g. "OK").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub response_phrase: Option<String>,
    /// Response headers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub headers: Option<FetchHeaders>,
    /// Response body.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FetchFulfillRequestResult {
    pub tab_id: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_text: Option<String>,
}

/// Fail a paused request with an error.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FetchFailRequestParams {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    /// CDP request ID to fail.
    pub request_id: String,
    /// Error reason string.
    pub error_reason: FetchErrorReason,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FetchFailRequestResult {
    pub tab_id: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_text: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn fetch_enable_params_round_trips() {
        let params = FetchEnableParams {
            session_id: "aa11".into(),
            tab_id: Some(7),
            patterns: Some(vec![FetchPattern {
                url: "https://example.com/api/*".into(),
                url_match_mode: Some(FetchPatternMode::Glob),
                request_stage: Some(FetchRequestStage::Request),
            }]),
        };
        let value = serde_json::to_value(&params).unwrap();
        assert_eq!(value["session_id"], "aa11");
        assert_eq!(value["patterns"][0]["url"], "https://example.com/api/*");
        assert_eq!(value["patterns"][0]["url_match_mode"], "glob");
        let round: FetchEnableParams = serde_json::from_value(value).unwrap();
        assert_eq!(round, params);
    }

    #[test]
    fn fetch_pattern_mode_serializes_lower() {
        assert_eq!(
            serde_json::to_value(FetchPatternMode::Glob).unwrap(),
            json!("glob")
        );
        assert_eq!(
            serde_json::to_value(FetchPatternMode::Regex).unwrap(),
            json!("regex")
        );
    }

    #[test]
    fn fetch_error_reason_serializes_snake() {
        assert_eq!(
            serde_json::to_value(FetchErrorReason::InternetDisconnected).unwrap(),
            json!("internet_disconnected")
        );
    }
}
