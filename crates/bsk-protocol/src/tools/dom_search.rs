//! `tool.dom_search` — search DOM for text/substring (CDP `DOM.performSearch`).

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct DomSearchParams {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    /// Substring to search for in the DOM.
    pub query: String,
    #[serde(default)]
    pub max_results: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct DomSearchResult {
    pub tab_id: i64,
    pub search_id: i64,
    #[serde(default)]
    pub result_count: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct DomGetSearchResultsParams {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    pub search_id: i64,
    #[serde(default)]
    pub from_index: u32,
    #[serde(default)]
    pub to_index: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct DomNodeResult {
    pub node_id: i64,
    pub search_id: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct DomNodeInfo {
    pub node_id: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outer_html: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_content: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct DomGetSearchResultsResult {
    pub tab_id: i64,
    pub nodes: Vec<DomNodeInfo>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct DomDiscardSearchResultsParams {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    pub search_id: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct DomDiscardSearchResultsResult {
    pub tab_id: i64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn dom_search_params_round_trips() {
        let params = DomSearchParams {
            session_id: "aa11".into(),
            tab_id: Some(5),
            query: "hello world".into(),
            max_results: 20,
        };
        let value = serde_json::to_value(&params).unwrap();
        assert_eq!(value["query"], "hello world");
        assert_eq!(value["max_results"], 20);
        let round: DomSearchParams = serde_json::from_value(value).unwrap();
        assert_eq!(round, params);
    }

    #[test]
    fn dom_search_result_round_trips() {
        let result = DomSearchResult {
            tab_id: 5,
            search_id: 123,
            result_count: 3,
        };
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["search_id"], 123);
        assert_eq!(value["result_count"], 3);
        let round: DomSearchResult = serde_json::from_value(value).unwrap();
        assert_eq!(round, result);
    }

    #[test]
    fn dom_node_info_round_trips() {
        let result = DomGetSearchResultsResult {
            tab_id: 5,
            nodes: vec![DomNodeInfo {
                node_id: 42,
                outer_html: Some("<div class=\"btn\">Click me</div>".into()),
                tag_name: Some("DIV".into()),
                text_content: Some("Click me".into()),
            }],
        };
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["nodes"][0]["tag_name"], json!("DIV"));
        assert_eq!(value["nodes"][0]["text_content"], json!("Click me"));
        let round: DomGetSearchResultsResult = serde_json::from_value(value).unwrap();
        assert_eq!(round, result);
    }
}
