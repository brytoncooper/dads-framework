//! The part of an expanded manifest that can affect one task: its own declaration, its project,
//! the prerequisites whose output it consumes, and the workspace settings that shape its closure.
//!
//! A receipt key hashes this slice in place of the manifest file, so other projects, other tasks,
//! `workspace.boundaries`, project tags, and selection-only settings (`fullFallback`,
//! `nonCodeSuffixes`, `discover`) never invalidate a task they cannot reach.

use crate::manifest::{DeclaredTask, Project, TestingManifest};
use crate::protocol::TaskModuleClosure;
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// One task's manifest slice as named fields, each holding canonical JSON.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskManifestSlice {
    pub fields: Vec<(String, String)>,
    /// The task's own declared command, then each prerequisite's.
    pub commands: Vec<SliceCommand>,
}

/// The text of one declared command, from which referenced binaries and scripts can be read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SliceCommand {
    pub cwd: Option<String>,
    pub words: Vec<String>,
}

pub(crate) struct ManifestSlicer<'a> {
    manifest: &'a TestingManifest,
    projects: BTreeMap<&'a str, &'a Project>,
    tasks: BTreeMap<&'a str, &'a DeclaredTask>,
}

impl<'a> ManifestSlicer<'a> {
    pub(crate) fn new(manifest: &'a TestingManifest) -> Self {
        Self {
            manifest,
            projects: manifest
                .projects
                .iter()
                .map(|project| (project.id.as_str(), project))
                .collect(),
            tasks: manifest
                .tasks
                .iter()
                .map(|task| (task.id.as_str(), task))
                .collect(),
        }
    }

    /// `None` when any part of the slice cannot be found or serialized; the caller then hashes the
    /// complete manifest.
    pub(crate) fn for_task(
        &self,
        task: &DeclaredTask,
        closure: Option<&TaskModuleClosure>,
    ) -> Option<TaskManifestSlice> {
        let mut fields = vec![field("schemaVersion", &self.manifest.schema_version)?];
        let mut commands = Vec::new();
        self.push_task("task", task, &mut fields, &mut commands)?;
        let prerequisites = transitive_prerequisites(&self.tasks, task)?;
        for prerequisite in &prerequisites {
            let label = format!("prerequisite.{}", prerequisite.id);
            self.push_task(&label, prerequisite, &mut fields, &mut commands)?;
        }
        let reads_sql =
            task.sql_impact.is_some() || prerequisites.iter().any(|item| item.sql_impact.is_some());
        self.push_workspace(reads_sql, closure, &mut fields)?;
        fields.sort_by(|left, right| left.0.cmp(&right.0));
        Some(TaskManifestSlice { fields, commands })
    }

    fn push_task(
        &self,
        label: &str,
        task: &DeclaredTask,
        fields: &mut Vec<(String, String)>,
        commands: &mut Vec<SliceCommand>,
    ) -> Option<()> {
        let project = self.projects.get(task.project.as_str())?;
        fields.push(field(&format!("{label}.project.id"), &project.id)?);
        fields.push(field(&format!("{label}.project.root"), &project.root)?);
        fields.push(field(
            &format!("{label}.project.fallbackDependencies"),
            &project.fallback_dependencies,
        )?);
        let Value::Object(declared) = serde_json::to_value(task).ok()? else {
            return None;
        };
        for (name, value) in &declared {
            match value {
                Value::Object(nested) if name == "execution" => {
                    for (nested_name, nested_value) in nested {
                        fields.push(field(
                            &format!("{label}.execution.{nested_name}"),
                            nested_value,
                        )?);
                    }
                }
                _ => fields.push(field(&format!("{label}.{name}"), value)?),
            }
        }
        let execution = &task.execution;
        commands.push(SliceCommand {
            cwd: execution.cwd.clone(),
            words: std::iter::once(&execution.executable)
                .chain(&execution.args)
                .chain(execution.env.values())
                .cloned()
                .collect(),
        });
        Some(())
    }

    fn push_workspace(
        &self,
        reads_sql: bool,
        closure: Option<&TaskModuleClosure>,
        fields: &mut Vec<(String, String)>,
    ) -> Option<()> {
        let workspace = &self.manifest.workspace;
        fields.push(field("workspace.root", &workspace.root)?);
        fields.push(field("workspace.ignorePaths", &workspace.ignore_paths)?);
        fields.push(field("workspace.pureFactories", &workspace.pure_factories)?);
        fields.push(field(
            "workspace.enforceDeclaredReads",
            &workspace.enforce_declared_reads,
        )?);
        if reads_sql {
            fields.push(field("workspace.sql", &workspace.sql)?);
        }
        for (module, scopes) in &workspace.dynamic_import_scopes {
            // Without a proven closure any declared module might be the one this task loads.
            if closure.is_none_or(|closure| closure.dynamic_import_modules.contains(module)) {
                fields.push(field(
                    &format!("workspace.dynamicImportScopes.{module}"),
                    scopes,
                )?);
            }
        }
        Some(())
    }
}

/// Every task `task` depends on, directly or not, ordered by id. `None` when one is undeclared.
pub(crate) fn transitive_prerequisites<'a>(
    tasks: &BTreeMap<&'a str, &'a DeclaredTask>,
    task: &DeclaredTask,
) -> Option<Vec<&'a DeclaredTask>> {
    let mut visited = BTreeSet::new();
    let mut pending: Vec<&str> = task.depends_on.iter().map(String::as_str).collect();
    let mut prerequisites = BTreeMap::new();
    while let Some(id) = pending.pop() {
        let prerequisite = *tasks.get(id)?;
        if visited.insert(prerequisite.id.as_str()) {
            prerequisites.insert(prerequisite.id.as_str(), prerequisite);
            pending.extend(prerequisite.depends_on.iter().map(String::as_str));
        }
    }
    Some(prerequisites.into_values().collect())
}

/// Serializes `value` with object keys sorted recursively so equal JSON values always produce
/// identical bytes even when another workspace crate enables `serde_json/preserve_order`.
pub(crate) fn canonical_json(value: &Value) -> String {
    match value {
        Value::Object(map) => {
            let mut entries: Vec<(&str, &Value)> =
                map.iter().map(|(k, v)| (k.as_str(), v)).collect();
            entries.sort_unstable_by(|left, right| left.0.cmp(right.0));
            let mut out = String::from("{");
            for (index, (key, item)) in entries.into_iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                if let Ok(encoded_key) = serde_json::to_string(key) {
                    out.push_str(&encoded_key);
                }
                out.push(':');
                out.push_str(&canonical_json(item));
            }
            out.push('}');
            out
        }
        Value::Array(items) => {
            let mut out = String::from("[");
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                out.push_str(&canonical_json(item));
            }
            out.push(']');
            out
        }
        _ => value.to_string(),
    }
}

fn field(name: &str, value: &impl Serialize) -> Option<(String, String)> {
    let canonical = serde_json::to_value(value).ok()?;
    Some((name.to_owned(), canonical_json(&canonical)))
}
