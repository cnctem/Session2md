//! CodeBuddy per-request usage extracted from a transcript record.
//!
//! The ported CodeBuddy session reader only needs the model id and token counts
//! recorded on `providerData`. Upstream shares these helpers with its usage
//! importer; Session2md has no usage database, so only the pure functions live
//! here.

use serde_json::Value;

/// Token counts of one CodeBuddy request. `input` excludes cache reads and writes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct TokenCounts {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub reasoning: u64,
}

fn number(value: &Value, pointer: &str) -> u64 {
    value.pointer(pointer).and_then(Value::as_u64).unwrap_or(0)
}

/// Usage of the request a record ends (`providerData.rawUsage`, falling back to
/// the normalized `providerData.usage`). `None` when the record carries no usage.
pub(crate) fn token_counts(provider_data: &Value) -> Option<TokenCounts> {
    if let Some(raw) = provider_data
        .get("rawUsage")
        .filter(|value| value.is_object())
    {
        let prompt = number(raw, "/prompt_tokens");
        let cache_read = [
            "/prompt_cache_hit_tokens",
            "/cache_read_input_tokens",
            "/cached_tokens",
            "/prompt_tokens_details/cached_tokens",
        ]
        .iter()
        .map(|pointer| number(raw, pointer))
        .max()
        .unwrap_or(0);
        let cache_write = number(raw, "/prompt_cache_write_tokens")
            .max(number(raw, "/cache_creation_input_tokens"));
        let reasoning = number(raw, "/completion_thinking_tokens")
            .max(number(raw, "/completion_tokens_details/reasoning_tokens"));
        return Some(TokenCounts {
            input: prompt.saturating_sub(cache_read.saturating_add(cache_write)),
            output: number(raw, "/completion_tokens"),
            cache_read,
            cache_write,
            reasoning,
        });
    }
    let usage = provider_data
        .get("usage")
        .filter(|value| value.is_object())?;
    let prompt = number(usage, "/inputTokens");
    let cache_read = usage
        .get("inputTokensDetails")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|detail| number(detail, "/cached_tokens"))
        .sum::<u64>();
    let reasoning = usage
        .get("outputTokensDetails")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|detail| number(detail, "/reasoning_tokens"))
        .sum::<u64>();
    Some(TokenCounts {
        input: prompt.saturating_sub(cache_read),
        output: number(usage, "/outputTokens"),
        cache_read,
        cache_write: 0,
        reasoning,
    })
}

/// The model id the request used. Custom models are recorded as
/// `custom-local:<id>`; the prefix is dropped so the id matches the model the
/// user configured.
pub(crate) fn request_model(provider_data: &Value) -> Option<String> {
    ["requestModelId", "model"]
        .iter()
        .find_map(|key| provider_data.get(*key).and_then(Value::as_str))
        .map(|model| strip_custom_prefix(model.trim()))
        .filter(|model| !model.is_empty())
        .map(str::to_string)
}

fn strip_custom_prefix(model: &str) -> &str {
    match model.split_once(':') {
        Some((prefix, id)) if prefix.starts_with("custom-") && !id.trim().is_empty() => id.trim(),
        _ => model,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn separates_cache_from_fresh_input() {
        let counts = token_counts(&json!({"rawUsage": {
            "prompt_tokens": 100,
            "prompt_cache_hit_tokens": 30,
            "completion_tokens": 7,
            "completion_thinking_tokens": 2
        }}))
        .expect("counts");
        assert_eq!(
            counts,
            TokenCounts {
                input: 70,
                output: 7,
                cache_read: 30,
                cache_write: 0,
                reasoning: 2,
            }
        );
    }

    #[test]
    fn ignores_records_without_usage() {
        assert!(token_counts(&json!({"model": "x"})).is_none());
    }

    #[test]
    fn strips_custom_model_prefix() {
        assert_eq!(
            request_model(&json!({"requestModelId": "custom-local:deepseek-flash"})).as_deref(),
            Some("deepseek-flash")
        );
    }
}
