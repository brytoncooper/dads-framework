//! The wire facts of the task receipt cache: what the planner proves can affect a task, the named
//! breakdown its receipt key is hashed from, and the comparison of two breakdowns.
use serde::{Deserialize, Serialize};

/// Planner-computed receipt cache inputs for one runnable task.
///
/// The planner is the single source of truth for what inputs can affect a task; the receipt cache
/// hashes strictly from this structure and fails closed whenever `cacheable` is `false` or absent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskCacheInputs {
    pub cacheable: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub project_roots: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub impact_paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extra_files: Vec<String>,
    /// What the proven module closure imports. Absent when no closure was proven, in which case
    /// the receipt key binds to whole tsconfig and lockfile bytes instead of a slice of them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub module_closure: Option<TaskModuleClosure>,
}

/// Receipt inputs of every selected test file of one narrowed task, each on its own, so an edit
/// that one test file cannot reach leaves its receipt valid.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskFileCacheInputs {
    /// Sorted modules inside the task's project that only the test files loading them depend on.
    /// Everything else under the project's root is an input of every file.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub separable_modules: Vec<String>,
    pub files: Vec<FileCacheInputs>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileCacheInputs {
    pub file: String,
    pub cache_inputs: TaskCacheInputs,
    /// The `separableModules` this file loads or reads.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub loaded_modules: Vec<String>,
}

/// The import facts of every module a task and its prerequisites can load.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskModuleClosure {
    /// Every non-relative specifier written in the closure, resolved or not, without its query.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bare_specifiers: Vec<String>,
    /// npm package names of the specifiers that resolved to no workspace file.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub external_packages: Vec<String>,
    /// Closure modules that have a `workspace.dynamicImportScopes` declaration.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dynamic_import_modules: Vec<String>,
}

/// One named input of a receipt key component. `value` is hashed along with `digest`, and is only
/// present when the input is short enough to be worth reading (an argument, a package version).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiptKeyEntry {
    pub name: String,
    pub digest: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
}

/// One named part of a receipt key: its entries, and the SHA-256 digest over all of them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiptKeyComponent {
    pub digest: String,
    pub entries: Vec<ReceiptKeyEntry>,
}

/// Everything a receipt key is hashed from. A key is the digest of these component digests, so two
/// keys differ exactly when at least one component does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiptKeyBreakdown {
    pub runtime: ReceiptKeyComponent,
    pub task_command: ReceiptKeyComponent,
    pub env: ReceiptKeyComponent,
    pub manifest_slice: ReceiptKeyComponent,
    pub tsconfig_options: ReceiptKeyComponent,
    pub tsconfig_paths: ReceiptKeyComponent,
    pub lockfile_packages: ReceiptKeyComponent,
    pub source_files: ReceiptKeyComponent,
    pub impact_files: ReceiptKeyComponent,
    pub extra_files: ReceiptKeyComponent,
    pub selected_files: ReceiptKeyComponent,
}

impl ReceiptKeyBreakdown {
    /// Every component under its wire name, in the order the key hashes them.
    pub fn components(&self) -> [(&'static str, &ReceiptKeyComponent); 11] {
        [
            ("runtime", &self.runtime),
            ("taskCommand", &self.task_command),
            ("env", &self.env),
            ("manifestSlice", &self.manifest_slice),
            ("tsconfigOptions", &self.tsconfig_options),
            ("tsconfigPaths", &self.tsconfig_paths),
            ("lockfilePackages", &self.lockfile_packages),
            ("sourceFiles", &self.source_files),
            ("impactFiles", &self.impact_files),
            ("extraFiles", &self.extra_files),
            ("selectedFiles", &self.selected_files),
        ]
    }
}

/// A receipt key together with the breakdown it was hashed from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainedReceiptKey {
    pub key: String,
    pub breakdown: ReceiptKeyBreakdown,
}

/// The receipt key of one planned task, or its absence when the task is not cacheable.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskCacheKey {
    pub task_id: String,
    pub cacheable: bool,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    pub explained: Option<ExplainedReceiptKey>,
}

/// One side of a `cache-diff`: a commit, or the working tree when `commit` is absent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheDiffSide {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reference: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    pub cacheable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CacheDiffChange {
    Added,
    Removed,
    Changed,
    /// The same entries in another order, where order is part of the input.
    Reordered,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheDiffEntry {
    pub name: String,
    pub change: CacheDiffChange,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_digest: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head_digest: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head_value: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheDiffComponent {
    pub component: String,
    pub base_digest: String,
    pub head_digest: String,
    pub entries: Vec<CacheDiffEntry>,
}

/// Which components of one task's receipt key differ between two states of the workspace.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheDiffResult {
    pub schema_version: u32,
    pub task_id: String,
    pub base: CacheDiffSide,
    pub head: CacheDiffSide,
    /// True only when both sides are cacheable and their keys are equal.
    pub identical: bool,
    pub components: Vec<CacheDiffComponent>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
}
