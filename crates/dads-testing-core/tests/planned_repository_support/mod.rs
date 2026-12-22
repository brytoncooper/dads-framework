//! A throwaway Git repository plus the one question the planning tests ask of it: which tasks run,
//! did the plan take the complete fallback, and which issues explain it.
use dads_testing_core::graph::{DependencyGraph, ImportFact, ImportKind, ModuleNode, SourceSpan};
use dads_testing_core::{NativeRequest, Operation, PlanResult, execute_request_with_graph};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::error::Error;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

pub type TestResult = Result<(), Box<dyn Error>>;

pub struct Repository(pub PathBuf);

impl Drop for Repository {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

impl Repository {
    pub fn new(name: &str) -> Result<Self, Box<dyn Error>> {
        let root = std::env::temp_dir().join(format!("dads-testing-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root)?;
        let repository = Self(root);
        repository.git(&["init", "-q"])?;
        Ok(repository)
    }

    pub fn write(&self, path: &str, contents: &str) -> TestResult {
        let file = self.0.join(path);
        fs::create_dir_all(file.parent().ok_or("a fixture path has a parent")?)?;
        fs::write(file, contents)?;
        Ok(())
    }

    pub fn write_json(&self, path: &str, contents: &Value) -> TestResult {
        self.write(path, &serde_json::to_string_pretty(contents)?)
    }

    pub fn git(&self, args: &[&str]) -> Result<String, Box<dyn Error>> {
        let output = Command::new("git")
            .args(["-c", "user.name=T", "-c", "user.email=t@e.invalid"])
            .args(args)
            .current_dir(&self.0)
            .output()?;
        assert!(output.status.success(), "git {args:?}: {output:?}");
        Ok(String::from_utf8(output.stdout)?.trim().to_owned())
    }

    /// Commits everything in the repository and returns the new commit's id.
    pub fn commit(&self, subject: &str) -> Result<String, Box<dyn Error>> {
        self.git(&["add", "-A"])?;
        self.git(&["commit", "-qm", subject])?;
        self.git(&["rev-parse", "HEAD"])
    }
}

pub fn plan_request(workspace: &Path, base: Option<&str>, head: Option<&str>) -> NativeRequest {
    NativeRequest {
        operation: Operation::Plan,
        workspace_root: workspace.display().to_string(),
        base: base.map(str::to_owned),
        head: head.map(str::to_owned),
        ..NativeRequest::default()
    }
}

pub fn plan(
    request: NativeRequest,
    graph: Option<DependencyGraph>,
) -> Result<PlanResult, Box<dyn Error>> {
    let response = execute_request_with_graph(request, graph);
    assert!(response.ok, "{response:?}");
    Ok(response.result.ok_or("missing result")?.plan)
}

pub fn selected(plan: &PlanResult) -> Vec<&str> {
    plan.tasks
        .iter()
        .filter(|task| task.decision == "run")
        .map(|task| task.id.as_str())
        .collect()
}

pub fn has_issue(plan: &PlanResult, code: &str) -> bool {
    plan.issues.iter().any(|issue| issue.code == code)
}

pub fn task(id: &str, project: &str, kind: &str, args: &[&str], impact: Value) -> Value {
    json!({
        "id": id,
        "project": project,
        "kind": kind,
        "execution": { "executable": "node", "args": args },
        "dependsOn": [],
        "impact": impact
    })
}

/// A module whose imports are `(specifier, resolved path, kind)`.
pub fn module(path: &str, imports: &[(&str, Option<&str>, ImportKind)]) -> ModuleNode {
    ModuleNode {
        path: path.to_owned(),
        language: "typescript".to_owned(),
        declarations: Vec::new(),
        references: Vec::new(),
        imports: imports
            .iter()
            .map(|(specifier, resolved_path, kind)| ImportFact {
                specifier: (*specifier).to_owned(),
                span: SourceSpan { start: 0, end: 10 },
                kind: *kind,
                type_only: false,
                requested_symbols: BTreeSet::from(["value".to_owned()]),
                namespace_import: false,
                reexport_all: false,
                reexport_namespace: None,
                resolved_path: resolved_path.map(str::to_owned),
                position: None,
                export_deps: None,
                member_reads: None,
            })
            .collect(),
    }
}
