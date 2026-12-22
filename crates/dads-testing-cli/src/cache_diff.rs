//! `cache-diff`: why one task's receipt key differs between two states of the workspace.
//!
//! Each side is planned exactly as `run --only --task <id> --cache` would plan it, against either
//! a throwaway checkout of a commit or the working tree itself, and the two key breakdowns are
//! compared.

use dads_testing_core::{
    CacheDiffResult, CacheDiffSide, NativeRequest, NativeResponse, PROTOCOL_SCHEMA_VERSION,
    ReceiptKeyBreakdown, cache_diff_response, diff_receipt_key_breakdowns,
};
use dads_testing_store::CommitSnapshot;
use std::path::Path;

pub(crate) fn answer(request: &NativeRequest) -> NativeResponse {
    match compare(request) {
        Ok(diff) => cache_diff_response(diff),
        Err(error) => NativeResponse::failure(error),
    }
}

fn compare(request: &NativeRequest) -> Result<CacheDiffResult, String> {
    let (task_id, base_reference) = validated(request)?;
    let base = commit_side(request, task_id, base_reference)?;
    let head = match &request.head {
        Some(reference) => commit_side(request, task_id, reference)?,
        None => working_tree_side(request, task_id)?,
    };
    let components = match (&base.breakdown, &head.breakdown) {
        (Some(base), Some(head)) => diff_receipt_key_breakdowns(base, head),
        _ => Vec::new(),
    };
    let notes = notes_for(request, &base, &head);
    Ok(CacheDiffResult {
        schema_version: PROTOCOL_SCHEMA_VERSION,
        task_id: task_id.to_owned(),
        identical: base.side.key.is_some() && base.side.key == head.side.key,
        base: base.side,
        head: head.side,
        components,
        notes,
    })
}

fn validated(request: &NativeRequest) -> Result<(&str, &str), String> {
    if request.schema_version != PROTOCOL_SCHEMA_VERSION {
        return Err(format!(
            "Unsupported request schemaVersion {}. Expected {PROTOCOL_SCHEMA_VERSION}.",
            request.schema_version
        ));
    }
    let [task_id] = request.task_ids.as_slice() else {
        return Err("cache-diff requires exactly one --task <id>.".to_owned());
    };
    let Some(base) = request.base.as_deref() else {
        return Err("cache-diff requires --base <sha>.".to_owned());
    };
    if request.all || request.only || request.plan_file.is_some() {
        return Err("cache-diff cannot be combined with --all, --only, or --plan-file.".to_owned());
    }
    if !Path::new(&request.workspace_root).is_absolute() {
        return Err("workspaceRoot must be an absolute path.".to_owned());
    }
    Ok((task_id, base))
}

/// One compared state, and the breakdown its key was hashed from when it has a key.
struct ComparedState {
    side: CacheDiffSide,
    breakdown: Option<ReceiptKeyBreakdown>,
}

fn commit_side(
    request: &NativeRequest,
    task_id: &str,
    reference: &str,
) -> Result<ComparedState, String> {
    let snapshot = CommitSnapshot::check_out(Path::new(&request.workspace_root), reference)?;
    let mut state = explain_task(request, task_id, snapshot.workspace_root())
        .map_err(|error| format!("Cannot plan {task_id} at {reference}: {error}"))?;
    state.side.reference = Some(reference.to_owned());
    state.side.commit = Some(snapshot.commit().to_owned());
    Ok(state)
}

fn working_tree_side(request: &NativeRequest, task_id: &str) -> Result<ComparedState, String> {
    explain_task(request, task_id, Path::new(&request.workspace_root))
        .map_err(|error| format!("Cannot plan {task_id} in the working tree: {error}"))
}

fn explain_task(
    request: &NativeRequest,
    task_id: &str,
    workspace_root: &Path,
) -> Result<ComparedState, String> {
    let response = crate::answer(NativeRequest {
        workspace_root: workspace_root.to_string_lossy().into_owned(),
        manifest_path: request.manifest_path.clone(),
        manifest: request.manifest.clone(),
        only: true,
        task_ids: vec![task_id.to_owned()],
        explain_cache_keys: true,
        ..NativeRequest::default()
    });
    let Some(result) = response.result else {
        return Err(response
            .error
            .unwrap_or_else(|| "the planner gave no reason.".to_owned()));
    };
    let explained = result
        .cache_keys
        .ok_or("the receipt store is unavailable.")?
        .into_iter()
        .find(|task| task.task_id == task_id)
        .and_then(|task| task.explained);
    let (key, breakdown) = explained.map_or((None, None), |explained| {
        (Some(explained.key), Some(explained.breakdown))
    });
    Ok(ComparedState {
        side: CacheDiffSide {
            reference: None,
            commit: None,
            cacheable: key.is_some(),
            key,
        },
        breakdown,
    })
}

fn notes_for(request: &NativeRequest, base: &ComparedState, head: &ComparedState) -> Vec<String> {
    let mut notes = Vec::new();
    for (name, state) in [("base", base), ("head", head)] {
        if !state.side.cacheable {
            notes.push(format!(
                "The task has no receipt key at {name}, so it always runs there and there is nothing to compare."
            ));
        }
    }
    if request.head.is_none() {
        notes.push(
            "head is the working tree, including uncommitted, untracked, and generated files that no commit has."
                .to_owned(),
        );
    } else {
        notes.push(
            "Commits are compared without Git-ignored or generated files, which a real run also hashes when the task declares them."
                .to_owned(),
        );
    }
    if request.manifest.is_some() {
        notes.push(
            "The manifest was inferred from the working tree and used for both sides.".to_owned(),
        );
    }
    notes
}
