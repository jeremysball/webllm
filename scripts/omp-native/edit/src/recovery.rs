use std::{ffi::OsStr, path::{Path, PathBuf}, time::{Duration, Instant}};

use crate::{Location, Resolved};

pub struct RecoveryGlob(String);

impl RecoveryGlob {
    pub fn new(authored: &str) -> Option<Self> {
        let path = authored.replace('\\', "/");
        let suffix = path.strip_prefix("./").unwrap_or(&path).trim_end_matches('/');
        (!suffix.is_empty()).then(|| Self(suffix.to_owned()))
    }

    fn matches(&self, path: &str) -> bool {
        path == self.0 || path.strip_suffix(&self.0).is_some_and(|p| p.ends_with('/'))
    }
}

pub fn recover(cwd: &Path, authored: &str) -> Option<Resolved> {
    let suffix = RecoveryGlob::new(authored)?;
    let cutoff = Instant::now() + Duration::from_secs(5);
    let mut found = None;
    let entries = ignore::WalkBuilder::new(cwd)
        .hidden(false).require_git(false).git_global(false)
        .filter_entry(|entry| entry.file_name() != OsStr::new(".git"))
        .build();
    for entry in entries {
        if Instant::now() >= cutoff {
            return None;
        }
        let Ok(entry) = entry else { continue };
        let Some(kind) = entry.file_type() else { continue };
        if !(kind.is_file() || kind.is_dir()) { continue; }
        let Ok(relative) = entry.path().strip_prefix(cwd) else { continue };
        let relative = relative.to_string_lossy();
        if !suffix.matches(&relative) { continue; }
        if found.is_some() { return None; }
        found = Some(Resolved {
            display: relative.into_owned(),
            location: Location::Disk(PathBuf::from(entry.path())),
        });
    }
    found
}
