//! Fail-closed narrowing for a testing-manifest edit confined to `workspace.boundaries`.
//!
//! Planning never reads `workspace.boundaries`; only `dad-test check-boundaries` does. When the
//! base and target manifests are equal once that block is removed, the edit is an input of the
//! boundary-checking tasks and of whatever the graph or a task's own `impact.paths` proves reads
//! the manifest. An unreadable or unparseable side, or a change anywhere else in the document,
//! returns `None` and leaves the ordinary conservative widening in place.

use crate::git::read_git_file;
use crate::graph::DependencyGraph;
use crate::manifest::{DeclaredTask, TestingManifest};
use crate::protocol::{IssueScope, IssueSeverity, PlanIssue, ResolvedScope};
use crate::scope::read_target_file;
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::Path;

#[derive(Debug, Default)]
pub(crate) struct BoundariesImpact {
    handled_manifest: Option<String>,
    task_ids: BTreeSet<String>,
    /// Modules the graph proves read the manifest file itself, plus their dependents.
    pub(crate) seeded_modules: Vec<String>,
}

impl BoundariesImpact {
    /// Whether `path` is the manifest whose edit was proven confined to `workspace.boundaries`.
    pub(crate) fn handles(&self, path: &str) -> bool {
        self.handled_manifest.as_deref() == Some(path)
    }

    /// Whether the task checks boundaries and must rerun because their configuration changed.
    pub(crate) fn selects(&self, task: &DeclaredTask) -> bool {
        self.task_ids.contains(&task.id)
    }
}

pub(crate) fn analyze_boundaries_impact(
    manifest: &TestingManifest,
    workspace_root: &Path,
    manifest_path: &str,
    scope: &ResolvedScope,
    graph: Option<&DependencyGraph>,
) -> Option<(BoundariesImpact, PlanIssue)> {
    if !scope.changed_paths.iter().any(|path| path == manifest_path) {
        return None;
    }
    let base = read_git_file(workspace_root, scope.base.as_deref()?, manifest_path)?;
    let target = read_target_file(workspace_root, scope, manifest_path)?;
    if manifest_without_boundaries(&base)? != manifest_without_boundaries(&target)? {
        return None;
    }
    let task_ids: BTreeSet<String> = manifest
        .tasks
        .iter()
        .filter(|task| checks_boundaries(task))
        .map(|task| task.id.clone())
        .collect();
    let issue = PlanIssue {
        path: Some(manifest_path.to_owned()),
        ..PlanIssue::new(
            "boundaries-config-narrowed",
            format!(
                "{manifest_path} changed only inside workspace.boundaries; selected {} boundary-checking task(s) instead of the complete fallback.",
                task_ids.len()
            ),
            IssueSeverity::Info,
            IssueScope::Workspace,
        )
    };
    let seeded_modules = graph.map_or_else(Vec::new, |graph| {
        let mut readers = graph.reachability_from([manifest_path.to_owned()]).paths;
        readers.remove(manifest_path);
        readers.into_iter().collect()
    });
    let impact = BoundariesImpact {
        handled_manifest: Some(manifest_path.to_owned()),
        task_ids,
        seeded_modules,
    };
    Some((impact, issue))
}

fn manifest_without_boundaries(raw: &str) -> Option<Value> {
    let mut document: Value = serde_json::from_str(raw).ok()?;
    document
        .get_mut("workspace")?
        .as_object_mut()?
        .remove("boundaries");
    Some(document)
}

/// A task checks boundaries when its command names them (`dad-test check-boundaries`,
/// `npm run lint:boundaries`) or its own name does (`web:boundary-lint`). The project half of a
/// `project:target` id is not consulted: it names what is checked, not what the task does.
fn checks_boundaries(task: &DeclaredTask) -> bool {
    let task_name = task
        .id
        .strip_prefix(&task.project)
        .and_then(|rest| rest.strip_prefix(':'))
        .unwrap_or(&task.id);
    task_name.contains("boundary")
        || task_name.contains("boundaries")
        || std::iter::once(&task.execution.executable)
            .chain(&task.execution.args)
            .any(|part| part.contains("boundaries"))
}
