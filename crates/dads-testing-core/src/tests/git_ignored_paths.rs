use crate::git::git_ignored_paths;
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "dads-testing-git-ignored-{name}-{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn git(dir: &Path, args: &[&str]) {
    let status = Command::new("git")
        .args(args)
        .current_dir(dir)
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?} failed");
}

fn write(dir: &Path, rel: &str, contents: &str) {
    let path = dir.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, contents).unwrap();
}

fn owned(paths: &[&str]) -> Vec<String> {
    paths.iter().map(|path| (*path).to_owned()).collect()
}

#[test]
fn reports_ignored_files_from_every_ignore_source_but_never_tracked_ones() {
    let dir = temp_dir("sources");
    git(&dir, &["init", "-q"]);
    write(&dir, ".gitignore", "scratch/\n");
    write(&dir, ".git/info/exclude", "local-only/\n");
    write(&dir, "libs/.gitignore", "wip/\n");
    for rel in [
        "scratch/a/project.json",
        "scratch/forced/project.json",
        "local-only/project.json",
        "libs/wip/project.json",
        "libs/kept/project.json",
        "fresh/project.json",
    ] {
        write(&dir, rel, "{}");
    }
    git(&dir, &["add", "-f", "scratch/forced/project.json"]);

    let ignored = git_ignored_paths(
        &dir,
        &owned(&[
            "scratch/a/project.json",
            "scratch/forced/project.json",
            "local-only/project.json",
            "libs/wip/project.json",
            "libs/kept/project.json",
            "fresh/project.json",
        ]),
    )
    .unwrap();

    let expected: BTreeSet<String> = owned(&[
        "scratch/a/project.json",
        "local-only/project.json",
        "libs/wip/project.json",
    ])
    .into_iter()
    .collect();
    assert_eq!(ignored, expected);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn answers_empty_when_nothing_is_ignored_and_none_outside_a_repository() {
    let repo = temp_dir("none-ignored");
    git(&repo, &["init", "-q"]);
    write(&repo, "libs/a/project.json", "{}");
    assert_eq!(
        git_ignored_paths(&repo, &owned(&["libs/a/project.json"])),
        Some(BTreeSet::new())
    );
    assert_eq!(git_ignored_paths(&repo, &[]), Some(BTreeSet::new()));

    let plain = temp_dir("not-a-repo");
    write(&plain, "libs/a/project.json", "{}");
    assert_eq!(
        git_ignored_paths(&plain, &owned(&["libs/a/project.json"])),
        None
    );
    let _ = fs::remove_dir_all(&repo);
    let _ = fs::remove_dir_all(&plain);
}

#[test]
fn large_batches_do_not_deadlock_on_the_output_pipe() {
    let dir = temp_dir("large-batch");
    git(&dir, &["init", "-q"]);
    write(&dir, ".gitignore", "scratch/\n");
    let paths: Vec<String> = (0..20_000)
        .map(|index| format!("scratch/some/deeply/nested/folder/{index}/project.json"))
        .collect();
    let ignored = git_ignored_paths(&dir, &paths).unwrap();
    assert_eq!(ignored.len(), paths.len());
    let _ = fs::remove_dir_all(&dir);
}
