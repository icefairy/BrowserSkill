//! `tool.cookie_get`, `tool.cookie_set`, `tool.cookie_delete` —
//! manage browser cookies via CDP `Network.*` methods.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CookieGetParams {
    pub session_id: String,
    /// Optional target tab. Defaults to the Agent Window's currently active tab.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    /// URL for which to return matching cookies. If omitted, returns all cookies for the tab's origin.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct Cookie {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub path: String,
    #[serde(default)]
    pub size: i32,
    #[serde(default)]
    pub http_only: bool,
    #[serde(default)]
    pub secure: bool,
    #[serde(default)]
    pub session: bool,
    #[serde(default)]
    pub same_site: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires: Option<f64>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub priority: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CookieGetResult {
    pub tab_id: i64,
    pub cookies: Vec<Cookie>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CookieSetParams {
    pub session_id: String,
    /// Optional target tab. Defaults to the Agent Window's currently active tab.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    /// The name of the cookie.
    pub name: String,
    /// The value of the cookie.
    pub value: String,
    /// The domain of the cookie (e.g. "example.com" or ".example.com").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub domain: Option<String>,
    /// The path of the cookie. Defaults to "/".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// Unix timestamp in seconds. If omitted or 0, cookie is a session cookie.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub http_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secure: Option<bool>,
    /// SameSite value: "none", "lax", or "strict". Defaults to "lax".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub same_site: Option<String>,
    /// Cookie priority: "low", "medium", or "high".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CookieSetResult {
    pub tab_id: i64,
    #[serde(default)]
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CookieDeleteParams {
    pub session_id: String,
    /// Optional target tab. Defaults to the Agent Window's currently active tab.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    /// The name of the cookie to delete.
    pub name: String,
    /// The domain of the cookie.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub domain: Option<String>,
    /// The path of the cookie.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// URL for which to delete cookies. If set, domain and path are ignored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CookieDeleteResult {
    pub tab_id: i64,
    #[serde(default)]
    pub deleted_count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_text: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn cookie_get_params_omit_optional_fields() {
        let params = CookieGetParams {
            session_id: "aa11".into(),
            tab_id: None,
            url: None,
        };
        let value = serde_json::to_value(&params).unwrap();
        assert_eq!(value["session_id"], "aa11");
        assert!(value.get("tab_id").is_none());
        assert!(value.get("url").is_none());
        let round: CookieGetParams = serde_json::from_value(value).unwrap();
        assert_eq!(round, params);
    }

    #[test]
    fn cookie_get_result_round_trips() {
        let result = CookieGetResult {
            tab_id: 5,
            cookies: vec![Cookie {
                name: "session".into(),
                value: "abc123".into(),
                domain: ".example.com".into(),
                path: "/".into(),
                size: 16,
                http_only: true,
                secure: true,
                session: false,
                same_site: "lax".into(),
                expires: Some(1735689600.0),
                priority: "medium".into(),
            }],
        };
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["cookies"][0]["name"], json!("session"));
        assert_eq!(value["cookies"][0]["http_only"], json!(true));
        let round: CookieGetResult = serde_json::from_value(value).unwrap();
        assert_eq!(round, result);
    }

    #[test]
    fn cookie_set_params_omit_optional_fields() {
        let params = CookieSetParams {
            session_id: "aa11".into(),
            tab_id: None,
            name: "token".into(),
            value: "xyz".into(),
            domain: Some("example.com".into()),
            path: None,
            expires: None,
            http_only: None,
            secure: None,
            same_site: None,
            priority: None,
        };
        let value = serde_json::to_value(&params).unwrap();
        assert_eq!(value["name"], "token");
        assert_eq!(value["value"], "xyz");
        assert_eq!(value["domain"], "example.com");
        assert!(value.get("path").is_none());
        assert!(value.get("expires").is_none());
        let round: CookieSetParams = serde_json::from_value(value).unwrap();
        assert_eq!(round, params);
    }

    #[test]
    fn cookie_delete_params_round_trips() {
        let params = CookieDeleteParams {
            session_id: "aa11".into(),
            tab_id: Some(7),
            name: "session".into(),
            domain: Some(".example.com".into()),
            path: Some("/".into()),
            url: None,
        };
        let value = serde_json::to_value(&params).unwrap();
        assert_eq!(value["name"], "session");
        assert_eq!(value["domain"], ".example.com");
        assert_eq!(value["path"], "/");
        assert_eq!(value["tab_id"], 7);
        let round: CookieDeleteParams = serde_json::from_value(value).unwrap();
        assert_eq!(round, params);
    }
}
