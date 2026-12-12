use std::{env, fs, ops::Range, path::{Component, Path, PathBuf}};

pub struct Source(PathBuf);

impl Source {
    pub fn verified() -> Self {
        println!("cargo:rerun-if-env-changed=OMP_V19_SOURCE");
        println!("cargo:rerun-if-env-changed=OMP_UPSTREAM_VERSION");
        let root = env::var_os("OMP_V19_SOURCE")
            .expect("OMP_V19_SOURCE must point to the verified OMP archive");
        let source = Self(fs::canonicalize(&root).unwrap_or_else(|error| {
            panic!("cannot resolve OMP_V19_SOURCE {root:?}: {error}")
        }));
        assert!(!source.0.join(".git").exists(), "expected an extracted OMP archive");
        let expected = env::var("OMP_UPSTREAM_VERSION")
            .expect("OMP_UPSTREAM_VERSION must come from the verified OMP pin");
        let manifest = source.text("Cargo.toml");
        let sections = manifest.code.lines().map(str::trim);
        let mut workspace = false;
        let mut version = None;
        let mut found = false;
        for line in sections {
            if line.starts_with('[') {
                workspace = line == "[workspace.package]";
                if workspace {
                    assert!(!found, "duplicate [workspace.package] in OMP Cargo.toml");
                    found = true;
                }
            } else if workspace {
                if let Some((key, value)) = line.split_once('=') {
                    if key.trim() == "version" {
                        assert!(version.is_none(), "duplicate workspace version in OMP Cargo.toml");
                        version = Some(value.trim());
                    }
                }
            }
        }
        let actual = version.and_then(|value| value.strip_prefix('"')?.strip_suffix('"'));
        assert!(!expected.is_empty() && actual == Some(expected.as_str()),
            "OMP Cargo.toml workspace version: expected {expected:?}, found {actual:?}");
        source
    }

    fn path(&self, file: &str) -> PathBuf {
        assert!(!file.is_empty() && Path::new(file).components()
            .all(|part| matches!(part, Component::Normal(_))),
            "expected archive-relative path, found {file:?}");
        self.0.join(file)
    }

    fn track(&self, file: &str) -> PathBuf {
        let path = self.path(file);
        let resolved = fs::canonicalize(&path)
            .unwrap_or_else(|error| panic!("cannot resolve OMP source {file}: {error}"));
        assert_eq!(resolved, path, "OMP source path traverses a symlink: {file}");
        println!("cargo:rerun-if-changed={}", path.display());
        path
    }

    pub fn file(&self, file: &str) -> PathBuf {
        let path = self.track(file);
        assert!(path.symlink_metadata().is_ok_and(|metadata| metadata.is_file()),
            "missing regular OMP source file: {}", path.display());
        path
    }

    pub fn text(&self, file: &str) -> Text {
        let path = self.file(file);
        let code = fs::read_to_string(&path)
            .unwrap_or_else(|error| panic!("cannot read {}: {error}", path.display()));
        Text { file: file.to_owned(), code }
    }

    pub fn rust(&self, file: &str, test_items: usize, doc_markers: usize) -> Text {
        let mut text = self.text(file);
        text.expect("#[cfg(test)]\n", test_items);
        if let Some(start) = text.code.find("\n#[cfg(test)]\n") {
            text.code.truncate(start);
        }
        text.replace_n("//!", "//", doc_markers);
        text
    }

    pub fn module(&self, stem: &str) -> String {
        let direct = format!("{stem}.rs");
        let nested = format!("{stem}/mod.rs");
        let direct_exists = self.path(&direct).is_file();
        let nested_exists = self.path(&nested).is_file();
        assert_ne!(direct_exists, nested_exists,
            "expected exactly one OMP module at {direct} or {nested}");
        if direct_exists { direct } else { nested }
    }

    pub fn track_tree(&self, dir: &str, expected: usize) {
        let count = self.walk(dir, &mut |file| { self.file(file); });
        assert_eq!(count, expected, "{dir}: unexpected source-tree file count");
    }

    pub fn copy(&self, file: &str, out: PathBuf) {
        let input = self.file(file);
        fs::create_dir_all(out.parent().unwrap()).unwrap();
        fs::copy(&input, &out).unwrap_or_else(|error| {
            panic!("cannot copy {} to {}: {error}", input.display(), out.display())
        });
    }

    pub fn copy_tree(&self, src: &str, out: &Path, expected: usize) {
        let count = self.walk(src, &mut |file| {
            self.copy(file, out.join(&file[src.len() + 1..]));
        });
        assert_eq!(count, expected, "{src}: unexpected source-tree file count");
    }

    pub fn paths(&self, dir: &str) -> impl Iterator<Item = (String, fs::FileType)> {
        let path = self.track(dir);
        fs::read_dir(&path)
            .unwrap_or_else(|error| panic!("cannot read {}: {error}", path.display()))
            .map(move |entry| {
                let entry = entry.unwrap();
                let kind = entry.file_type().unwrap();
                let name = entry.file_name().into_string().unwrap();
                (format!("{dir}/{name}"), kind)
            })
    }

    fn walk(&self, dir: &str, visit: &mut impl FnMut(&str)) -> usize {
        let mut count = 0;
        for (file, kind) in self.paths(dir) {
            if kind.is_dir() {
                count += self.walk(&file, visit);
            } else {
                assert!(kind.is_file(), "expected a regular OMP source file: {file}");
                visit(&file);
                count += 1;
            }
        }
        count
    }
}

pub fn out_dir() -> PathBuf {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed={}", file!());
    PathBuf::from(env::var_os("OUT_DIR").expect("Cargo OUT_DIR"))
}

pub fn stage(path: PathBuf, data: impl AsRef<[u8]>) {
    fs::write(&path, data)
        .unwrap_or_else(|error| panic!("cannot stage {}: {error}", path.display()));
}

pub struct Text {
    file: String,
    pub code: String,
}

impl Text {
    pub fn expect(&self, needle: &str, count: usize) {
        assert_eq!(self.code.matches(needle).count(), count,
            "{}: occurrence count changed for {needle:?}", self.file);
    }

    pub fn unique(&self, needle: &str) -> usize {
        self.expect(needle, 1);
        self.code.find(needle).unwrap()
    }

    pub fn replace(&mut self, old: &str, new: &str) {
        let start = self.unique(old);
        self.code.replace_range(start..start + old.len(), new);
    }

    pub fn replace_n(&mut self, old: &str, new: &str, count: usize) {
        if count == 1 {
            self.replace(old, new);
        } else {
            self.expect(old, count);
            if count > 0 {
                self.code = self.code.replace(old, new);
            }
        }
    }

    pub fn block_end(&self, start: usize) -> usize {
        self.code[start..].find("\n}\n")
            .unwrap_or_else(|| panic!("{}: unterminated top-level block", self.file)) + start + 2
    }

    pub fn remove(&mut self, range: Range<usize>) {
        self.code.replace_range(range, "");
    }

    pub fn remove_napi_fn(&mut self, name: &str) {
        let start = self.unique(&format!("\npub fn {name}("));
        let wrapper = self.code[..start].rfind("\n\n")
            .unwrap_or_else(|| panic!("{}: no wrapper boundary for {name}", self.file));
        let prefix = self.code[wrapper..start].strip_suffix("\n#[napi]")
            .unwrap_or_else(|| panic!("{}: expected N-API annotation for {name}", self.file));
        assert!(prefix.lines().all(|line| line.is_empty() || line.starts_with("///")),
            "{}: unexpected wrapper prefix for {name}", self.file);
        self.remove(wrapper..self.block_end(start));
    }

    pub fn strip_napi_attrs(&mut self, attributes: &[(&str, usize)]) {
        for &(attribute, count) in attributes {
            self.replace_n(attribute, "", count);
        }
        self.expect("#[napi", 0);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn validate_source() {
        super::super::main();
    }
}
