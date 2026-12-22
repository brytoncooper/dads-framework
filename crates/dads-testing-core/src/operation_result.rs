//! The envelope an operation answers in: its own result beside the plan every response carries.

use crate::protocol::{
    CacheDiffResult, NativeResponse, OperationResult, PROTOCOL_SCHEMA_VERSION, PlanCounts,
    PlanResult, ResolvedScope,
};

/// The response to a `cache-diff` request. The comparison needs a language frontend and a receipt
/// store on both sides, so the host that owns them computes it and the core only frames it.
pub fn cache_diff_response(diff: CacheDiffResult) -> NativeResponse {
    let mut result = result_for("cache-diff", empty_plan_for("cache-diff"));
    result.cache_diff = Some(diff);
    NativeResponse::success(result)
}

pub(crate) fn result_for(operation: &str, plan: PlanResult) -> OperationResult {
    OperationResult {
        operation: operation.into(),
        plan,
        run: None,
        diagnose: None,
        doctor: None,
        hotspots: None,
        manifest: None,
        boundaries: None,
        cache_keys: None,
        cache_diff: None,
    }
}

pub(crate) fn empty_plan_for(kind: &str) -> PlanResult {
    PlanResult {
        schema_version: PROTOCOL_SCHEMA_VERSION,
        scope: ResolvedScope {
            kind: kind.into(),
            base: None,
            head: None,
            changed_paths: Vec::new(),
            full_fallback: false,
        },
        tasks: Vec::new(),
        issues: Vec::new(),
        complete: true,
        counts: PlanCounts {
            run: 0,
            skip_proven_unaffected: 0,
        },
        shard: None,
        workspace_fingerprint: None,
    }
}
