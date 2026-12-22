//! Unresolved imports in Vitest configs for `dad-test doctor`. A config is reached by every test
//! in its project, so one unresolved import there widens the project whenever any file is deleted.

use crate::graph::{DependencyGraph, GraphUncertainty};
use crate::manifest::TestingManifest;
use crate::protocol::{DoctorFinding, IssueSeverity};
use crate::scope::{deepest_project_for_path, path_matches_impact};

const VITEST_CONFIG_NAMES: &[&str] = &[
    "vitest.config.ts",
    "vitest.config.mts",
    "vitest.config.cts",
    "vitest.config.js",
    "vitest.config.mjs",
    "vitest.config.cjs",
];

pub(crate) fn check_vitest_config_imports(
    manifest: &TestingManifest,
    graph: Option<&DependencyGraph>,
    findings: &mut Vec<DoctorFinding>,
) {
    let Some(graph) = graph else {
        return;
    };
    for uncertainty in graph.uncertainties() {
        let is_ignored = manifest
            .workspace
            .ignore_paths
            .iter()
            .any(|pattern| path_matches_impact(&uncertainty.path, pattern));
        if uncertainty.is_unresolved_import() && is_vitest_config(&uncertainty.path) && !is_ignored
        {
            findings.push(unresolved_import_finding(manifest, &uncertainty));
        }
    }
}

fn unresolved_import_finding(
    manifest: &TestingManifest,
    uncertainty: &GraphUncertainty,
) -> DoctorFinding {
    let path = &uncertainty.path;
    let line = uncertainty
        .location
        .as_ref()
        .map_or_else(String::new, |location| {
            format!(":{}", location.position.line)
        });
    let fix = if uncertainty.code == "unresolved-bare-module" {
        "Map the import in tsconfig.paths.json, or declare its package as a \"file:...\" dependency in package.json. A \"file:...\" target must stay inside the workspace and its entry file must not be gitignored build output."
    } else {
        "Correct the import path, or map it in tsconfig.paths.json."
    };
    DoctorFinding {
        code: "vitest-config-unresolved-import".to_owned(),
        severity: IssueSeverity::Uncertainty,
        project: deepest_project_for_path(&manifest.projects, path)
            .map(|project| project.id.clone()),
        task_id: None,
        path: Some(path.clone()),
        message: format!(
            "{path}{line} has an unresolved import, so deleting any file will widen every project that depends on this config (unresolved-import-after-delete). {}",
            uncertainty.message
        ),
        fix: fix.to_owned(),
    }
}

fn is_vitest_config(path: &str) -> bool {
    let file_name = path.rsplit('/').next().unwrap_or(path);
    VITEST_CONFIG_NAMES.contains(&file_name)
}
