//! Comparing two receipt key breakdowns component by component, entry by entry.

use crate::protocol::{
    CacheDiffChange, CacheDiffComponent, CacheDiffEntry, ReceiptKeyBreakdown, ReceiptKeyComponent,
    ReceiptKeyEntry,
};
use std::collections::BTreeMap;

/// Every component whose digest differs, in key order, with the entries that account for it.
pub fn diff_receipt_key_breakdowns(
    base: &ReceiptKeyBreakdown,
    head: &ReceiptKeyBreakdown,
) -> Vec<CacheDiffComponent> {
    base.components()
        .into_iter()
        .zip(head.components())
        .filter(|((_, base), (_, head))| base.digest != head.digest)
        .map(|((name, base), (_, head))| CacheDiffComponent {
            component: name.to_owned(),
            base_digest: base.digest.clone(),
            head_digest: head.digest.clone(),
            entries: diff_entries(base, head),
        })
        .collect()
}

fn diff_entries(base: &ReceiptKeyComponent, head: &ReceiptKeyComponent) -> Vec<CacheDiffEntry> {
    let mut by_name: BTreeMap<&str, (Option<&ReceiptKeyEntry>, Option<&ReceiptKeyEntry>)> =
        BTreeMap::new();
    for entry in &base.entries {
        by_name.entry(&entry.name).or_default().0 = Some(entry);
    }
    for entry in &head.entries {
        by_name.entry(&entry.name).or_default().1 = Some(entry);
    }
    let differing: Vec<CacheDiffEntry> = by_name
        .into_iter()
        .filter(|(_, (base, head))| base != head)
        .map(|(name, (base, head))| diff_entry(name, base, head))
        .collect();
    if differing.is_empty() {
        // The digests differ although every entry matches, so only their order can have moved.
        return vec![CacheDiffEntry {
            name: "(entry order)".to_owned(),
            change: CacheDiffChange::Reordered,
            base_digest: None,
            head_digest: None,
            base_value: None,
            head_value: None,
        }];
    }
    differing
}

fn diff_entry(
    name: &str,
    base: Option<&ReceiptKeyEntry>,
    head: Option<&ReceiptKeyEntry>,
) -> CacheDiffEntry {
    CacheDiffEntry {
        name: name.to_owned(),
        change: match (base, head) {
            (None, _) => CacheDiffChange::Added,
            (_, None) => CacheDiffChange::Removed,
            _ => CacheDiffChange::Changed,
        },
        base_digest: base.map(|entry| entry.digest.clone()),
        head_digest: head.map(|entry| entry.digest.clone()),
        base_value: base.and_then(|entry| entry.value.clone()),
        head_value: head.and_then(|entry| entry.value.clone()),
    }
}
