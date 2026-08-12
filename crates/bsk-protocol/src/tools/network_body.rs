//! `tool.network_body` — fetch a request or response body for a network entry.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct NetworkBodyParams {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    /// CDP `requestId` from a `tool.network` entry.
    pub request_id: String,
    /// Which body to fetch.
    pub body_type: NetworkBodyType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(range(min = 1))]
    pub max_chars: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum NetworkBodyType {
    Response,
    Request,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct NetworkBodyResult {
    pub tab_id: i64,
    /// Body as text (truncated to max_chars).
    pub text: String,
    /// Whether the body was truncated.
    #[serde(default)]
    pub truncated: bool,
    /// Number of UTF-8 bytes of the original body.
    pub byte_size: u32,
    /// MIME type of the body (best-effort from CDP).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    /// Error text if body fetch failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_text: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn network_body_params_round_trips() {
        let params = NetworkBodyParams {
            session_id: "aa11".into(),
            tab_id: Some(5),
            request_id: "req-42".into(),
            body_type: NetworkBodyType::Response,
            max_chars: Some(8192),
        };
        let value = serde_json::to_value(&params).unwrap();
        assert_eq!(value["request_id"], "req-42");
        assert_eq!(value["body_type"], json!("response"));
        assert_eq!(value["max_chars"], 8192);
        let round: NetworkBodyParams = serde_json::from_value(value).unwrap();
        assert_eq!(round, params);
    }

    #[test]
    fn network_body_result_round_trips() {
        let result = NetworkBodyResult {
            tab_id: 5,
            text: "{\"key\": \"value\"}".into(),
            truncated: false,
            byte_size: 17,
            mime_type: Some("application/json".into()),
            error_text: None,
        };
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["text"], "{\"key\": \"value\"}");
        assert_eq!(value["byte_size"], 17);
        let round: NetworkBodyResult = serde_json::from_value(value).unwrap();
        assert_eq!(round, result);
    }

    #[test]
    fn body_type_enum_serializes_lower() {
        let v = serde_json::to_value(NetworkBodyType::Request).unwrap();
        assert_eq!(v, json!("request"));
        let v = serde_json::to_value(NetworkBodyType::Response).unwrap();
        assert_eq!(v, json!("response"));
    }
}
