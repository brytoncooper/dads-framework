//! Turning named inputs into the component digests, and component digests into a receipt key.

use dads_testing_core::{ReceiptKeyBreakdown, ReceiptKeyComponent, ReceiptKeyEntry};
use sha2::{Digest, Sha256};

const RECEIPT_KEY_DOMAIN: &[u8] = b"dads-testing-receipt-v6\0";
/// Longer values are identified by digest alone; a reader compares the files themselves.
const MAX_READABLE_VALUE: usize = 400;

#[derive(Default)]
pub(crate) struct ComponentBuilder {
    entries: Vec<ReceiptKeyEntry>,
}

impl ComponentBuilder {
    /// An input that is its own text, such as an argument.
    pub(crate) fn push_text(&mut self, name: impl Into<String>, text: &str) {
        self.push_digest(
            name,
            sha256_hex(text.as_bytes()),
            (text.len() <= MAX_READABLE_VALUE).then(|| text.to_owned()),
        );
    }

    pub(crate) fn push_digest(
        &mut self,
        name: impl Into<String>,
        digest: String,
        value: Option<String>,
    ) {
        self.entries.push(ReceiptKeyEntry {
            name: name.into(),
            digest,
            value,
        });
    }

    pub(crate) fn finish(self) -> ReceiptKeyComponent {
        let mut hasher = Sha256::new();
        for entry in &self.entries {
            hash_field(&mut hasher, "name", entry.name.as_bytes());
            hash_field(&mut hasher, "digest", entry.digest.as_bytes());
            if let Some(value) = &entry.value {
                hash_field(&mut hasher, "value", value.as_bytes());
            }
        }
        ReceiptKeyComponent {
            digest: hex(hasher.finalize()),
            entries: self.entries,
        }
    }
}

/// The receipt key is a digest of the component digests, so a breakdown always accounts for every
/// byte that can change it.
pub(crate) fn receipt_key(breakdown: &ReceiptKeyBreakdown) -> String {
    let mut hasher = Sha256::new();
    hasher.update(RECEIPT_KEY_DOMAIN);
    for (name, component) in breakdown.components() {
        hash_field(&mut hasher, name, component.digest.as_bytes());
    }
    hex(hasher.finalize())
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    hex(Sha256::digest(bytes))
}

pub(crate) fn hex(digest: impl AsRef<[u8]>) -> String {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(digest.as_ref().len() * 2);
    for byte in digest.as_ref() {
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

fn hash_field(hasher: &mut Sha256, tag: &str, bytes: &[u8]) {
    hasher.update(tag.as_bytes());
    hasher.update([0]);
    hasher.update((bytes.len() as u64).to_le_bytes());
    hasher.update(bytes);
    hasher.update([0]);
}
