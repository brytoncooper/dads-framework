//! Where a request's manifest comes from: the declared file on disk, or the canonical manifest a
//! host synthesized inline in zero-config mode. Both reach the planner as one expanded manifest
//! plus the identity a receipt key and a graph snapshot are bound to.
use crate::discover::expand_manifest;
use crate::execute::{TestingError, message};
use crate::manifest::{
    DEFAULT_MANIFEST_PATH, TestingManifest, load_manifest, parse_inline_manifest,
};
use crate::protocol::NativeRequest;
use crate::receipts::ManifestIdentity;
use crate::scope::{absolute_existing_directory, resolve_existing_inside};
use std::path::{Path, PathBuf};

/// The source a loaded manifest was read from.
#[derive(Debug, Clone)]
pub(crate) enum ManifestOrigin {
    /// The resolved manifest file inside the workspace.
    File(PathBuf),
    /// The canonical serialized bytes of an inline (inferred) manifest.
    Inline(Vec<u8>),
}

impl ManifestOrigin {
    pub(crate) fn identity(&self) -> ManifestIdentity<'_> {
        match self {
            Self::File(path) => ManifestIdentity::File(path),
            Self::Inline(bytes) => ManifestIdentity::Inline(bytes),
        }
    }
}

/// The workspace root a request names, where its manifest came from, and the expanded manifest.
pub(crate) fn load_declared_manifest(
    request: &NativeRequest,
) -> Result<(PathBuf, ManifestOrigin, TestingManifest), TestingError> {
    let workspace_root = absolute_existing_directory(&request.workspace_root, "workspaceRoot")?;
    if let Some(inline) = request.manifest.as_ref() {
        if request.manifest_path.is_some() {
            return Err(message(
                "manifest and manifestPath cannot both be set: an inline manifest replaces the manifest file.",
            ));
        }
        let manifest = expand_manifest(parse_inline_manifest(inline)?, &workspace_root)?;
        let bytes = canonical_manifest_bytes(&manifest)?;
        return Ok((workspace_root, ManifestOrigin::Inline(bytes), manifest));
    }
    let manifest_path = request
        .manifest_path
        .as_deref()
        .unwrap_or(DEFAULT_MANIFEST_PATH);
    if request.manifest_path.is_some() && !workspace_root.join(manifest_path).exists() {
        return Err(message(format!(
            "Manifest not found: {manifest_path} (manifestPath). An explicitly named manifest is never replaced by zero-config inference; create it with 'dad-test init --manifest {manifest_path}' or omit --manifest."
        )));
    }
    let manifest_file =
        resolve_existing_inside(&workspace_root, Path::new(manifest_path), "manifestPath")?;
    let manifest = expand_manifest(load_manifest(&manifest_file)?, &workspace_root)?;
    Ok((
        workspace_root,
        ManifestOrigin::File(manifest_file),
        manifest,
    ))
}

/// Whether the request declares any manifest: inline, explicitly named, or the default file.
pub(crate) fn request_declares_manifest(request: &NativeRequest, workspace_root: &Path) -> bool {
    request.manifest.is_some()
        || request.manifest_path.is_some()
        || workspace_root.join(DEFAULT_MANIFEST_PATH).is_file()
}

/// The canonical serialized bytes of a request's inline manifest after expansion, or `None` when
/// the request carries no inline manifest or it cannot be parsed. Snapshot and receipt identities
/// hash these bytes in place of a manifest file that does not exist.
pub fn inline_manifest_bytes(request: &NativeRequest) -> Option<Vec<u8>> {
    request.manifest.as_ref()?;
    match load_declared_manifest(request).ok()? {
        (_, ManifestOrigin::Inline(bytes), _) => Some(bytes),
        (_, ManifestOrigin::File(_), _) => None,
    }
}

fn canonical_manifest_bytes(manifest: &TestingManifest) -> Result<Vec<u8>, TestingError> {
    serde_json::to_vec(manifest)
        .map_err(|error| message(format!("Unable to serialize inline manifest: {error}")))
}
