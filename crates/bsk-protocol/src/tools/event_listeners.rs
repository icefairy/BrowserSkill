//! `tool.event_listeners` — list event listeners on a DOM element
//! (CDP `DOMDebugger.getEventListeners`).

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct EventListenersParams {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    /// `@e<N>` ref from a snapshot, or a CSS selector.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ref_: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selector: Option<String>,
    /// Optional event type filter (e.g. "click", "keydown", "mousemove").
    /// If omitted, returns all event types for the element.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event_type: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct EventListener {
    /// Event type (e.g. "click", "keydown", "mousemove").
    pub event_type: String,
    /// Unique ID for this listener (can be used for removal).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub listener_id: Option<u64>,
    /// Source URL of the listener's script.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// Line number in the source URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    /// Column number in the source URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column: Option<u32>,
    /// Human-readable listener description (function name or inline code).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Whether this is an inline event handler (e.g. `onclick="..."`).
    #[serde(default)]
    pub is_inline: bool,
    /// Whether this listener uses `capture` phase.
    #[serde(default)]
    pub capture: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct EventListenersResult {
    pub tab_id: i64,
    pub listeners: Vec<EventListener>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn event_listeners_params_round_trips() {
        let params = EventListenersParams {
            session_id: "aa11".into(),
            tab_id: Some(5),
            ref_: Some("@e3".into()),
            selector: None,
            event_type: Some("click".into()),
        };
        let value = serde_json::to_value(&params).unwrap();
        assert_eq!(value["ref"], "@e3");
        assert_eq!(value["event_type"], "click");
        let round: EventListenersParams = serde_json::from_value(value).unwrap();
        assert_eq!(round, params);
    }

    #[test]
    fn event_listeners_result_round_trips() {
        let result = EventListenersResult {
            tab_id: 5,
            listeners: vec![EventListener {
                event_type: "click".into(),
                listener_id: Some(1),
                url: Some("app.js".into()),
                line: Some(42),
                column: Some(5),
                description: Some("handleClick".into()),
                is_inline: false,
                capture: false,
            }],
        };
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["listeners"][0]["event_type"], json!("click"));
        assert_eq!(value["listeners"][0]["url"], json!("app.js"));
        assert_eq!(value["listeners"][0]["line"], json!(42));
        let round: EventListenersResult = serde_json::from_value(value).unwrap();
        assert_eq!(round, result);
    }
}
