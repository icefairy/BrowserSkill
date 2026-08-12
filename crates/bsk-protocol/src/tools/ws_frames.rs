//! `tool.ws_frames` — capture WebSocket frames sent/received on a tab.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// Direction of a WebSocket frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum WsFrameDirection {
    /// Frame sent from the page to the server.
    Sent,
    /// Frame received by the page from the server.
    Received,
}

/// Opcode for a WebSocket frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum WsFrameOpcode {
    Text,
    Binary,
    Close,
    Ping,
    Pong,
}

/// A single WebSocket frame captured via CDP `WebSocket.*` events.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct WsFrame {
    /// Sequence number within this capture session.
    pub sequence: u64,
    /// Direction of the frame.
    pub direction: WsFrameDirection,
    /// Frame opcode.
    pub opcode: WsFrameOpcode,
    /// WebSocket URL this frame belongs to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// Frame payload as text. For binary frames, best-effort UTF-8 decoding.
    pub text: String,
    /// Whether the text payload was truncated.
    #[serde(default)]
    pub truncated: bool,
    /// Number of raw bytes in the frame payload.
    pub byte_size: u32,
    /// CDP event timestamp.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timestamp: Option<f64>,
    /// Close code (close frames only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub close_code: Option<u16>,
    /// Close reason (close frames only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub close_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct WsFramesParams {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    /// Return frames with sequence > this cursor.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since: Option<u64>,
    /// Maximum frames to return (default 50, cap 200).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
    /// Max chars per frame text (default 1000, cap 4096).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_text_chars: Option<u32>,
    /// Only return frames for this URL (prefix match).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct WsFramesResult {
    pub tab_id: i64,
    pub frames: Vec<WsFrame>,
    pub next_since: u64,
    pub truncated: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ws_frame_round_trips() {
        let frame = WsFrame {
            sequence: 42,
            direction: WsFrameDirection::Received,
            opcode: WsFrameOpcode::Text,
            url: Some("wss://example.com/ws".into()),
            text: "{\"event\":\"data\"}".into(),
            truncated: false,
            byte_size: 17,
            timestamp: Some(1234567.89),
            close_code: None,
            close_reason: None,
        };
        let value = serde_json::to_value(&frame).unwrap();
        assert_eq!(value["direction"], "received");
        assert_eq!(value["opcode"], "text");
        assert_eq!(value["byte_size"], 17);
        let round: WsFrame = serde_json::from_value(value).unwrap();
        assert_eq!(round, frame);
    }

    #[test]
    fn ws_frames_params_round_trips() {
        let params = WsFramesParams {
            session_id: "aa11".into(),
            tab_id: Some(7),
            since: Some(3),
            limit: Some(50),
            max_text_chars: Some(1000),
            url: Some("wss://example.com/ws".into()),
        };
        let value = serde_json::to_value(&params).unwrap();
        assert_eq!(value["session_id"], "aa11");
        assert_eq!(value["limit"], 50);
        assert_eq!(value["url"], "wss://example.com/ws");
        let round: WsFramesParams = serde_json::from_value(value).unwrap();
        assert_eq!(round, params);
    }

    #[test]
    fn opcode_enum_serializes_lower() {
        assert_eq!(
            serde_json::to_value(WsFrameOpcode::Text).unwrap(),
            json!("text")
        );
        assert_eq!(
            serde_json::to_value(WsFrameOpcode::Binary).unwrap(),
            json!("binary")
        );
        assert_eq!(
            serde_json::to_value(WsFrameOpcode::Close).unwrap(),
            json!("close")
        );
    }
}
