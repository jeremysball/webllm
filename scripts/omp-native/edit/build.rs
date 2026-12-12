#[allow(dead_code)]
#[path = "../upstream.rs"]
mod upstream;
use upstream::{Source, out_dir, stage};

fn edit_lib(source: &Source) -> String {
    let base = "crates/edit/src";
    let mut lib = source.rust(&format!("{base}/lib.rs"), 0, 20);
    lib.replace_n("../prompts/", "edit/prompts/", 5);
    lib.replace_n("../grammars/", "edit/grammars/", 3);
    let mut count = 0;
    let mut seen = std::collections::BTreeSet::new();
    let mut code = String::new();
    for line in lib.code.split_inclusive('\n') {
        let line_text = line.trim_end();
        let decl = line_text.strip_prefix("pub ").unwrap_or(line_text);
        if let Some(name) = decl.strip_prefix("mod ").and_then(|line| line.strip_suffix(';')) {
            assert!(seen.insert(name), "{base}/lib.rs: duplicate module {name}");
            let module = source.module(&format!("{base}/{name}"));
            let path = module.strip_prefix("crates/").unwrap();
            use std::fmt::Write as _;
            writeln!(code, "#[path = {path:?}]").unwrap();
            count += 1;
        }
        code.push_str(line);
    }
    assert_eq!(count, 13, "{base}/lib.rs: unexpected external module count");
    code
}

fn main() {
    println!("cargo:rerun-if-env-changed=WASI_SDK_PATH");
    let source = Source::verified();
    let out = out_dir();
    for (dir, count) in [("src", 38), ("grammars", 3), ("prompts", 5)] {
        source.copy_tree(&format!("crates/edit/{dir}"), &out.join("edit").join(dir), count);
    }
    stage(out.join("pinned_edit.rs"), edit_lib(&source));

    let mut policy = source.text("crates/edit/src/path_policy.rs");
    policy.replace("use omp_xfs::{FileType, pattern::Glob};\n", "");
    let start = policy.unique("\n/// Trailing-suffix matcher");
    let tail = policy.unique("\nfn escape_glob_metachars(");
    assert!(start < tail, "unexpected order of OMP edit path-policy helpers");
    policy.remove(start..policy.block_end(tail));
    // Run Bun's POSIX VFS has no symlinks. WASI realpath needs readlink;
    // metadata plus lexical normalization preserves the VFS behavior here.
    policy.replace_n("std::fs::canonicalize(", "canonicalize_vfs(", 5);
    policy.code.push_str("\nfn canonicalize_vfs(path: &Path) -> std::io::Result<PathBuf> {\n\
        std::fs::metadata(path)?;\n\
        Ok(lexical_normalize(path))\n}\n");
    stage(out.join("edit/src/path_policy.rs"), policy.code);

    let mut files = source.text("crates/edit/src/files.rs");
    files.replace("path_policy::{PathPolicy, RecoveryGlob, UrlAnswer},",
        "path_policy::{PathPolicy, UrlAnswer},\n\trecovery::RecoveryGlob,");
    stage(out.join("edit/src/files.rs"), files.code);

    let ast = out.join("ast");
    for name in ["block.rs", "parse_cache.rs", "summary.rs"] {
        source.copy(&format!("crates/ast/src/{name}"), ast.join(name));
    }
    source.copy_tree("crates/ast/src/language", &ast.join("language"), 4);
    source.copy("crates/diff/src/lib.rs", out.join("diff.rs"));
    stage(out.join("ast.rs"), "#[path = \"ast/block.rs\"] pub mod block;\n\
        #[path = \"ast/language/mod.rs\"] pub mod language;\n\
        #[path = \"ast/parse_cache.rs\"] #[allow(dead_code)] mod parse_cache;\n\
        #[path = \"ast/summary.rs\"] pub mod summary;\n");
    stage(out.join("pinned_diff.rs"), "#[path = \"diff.rs\"] mod diff_core;\n");

    source.copy_tree("crates/vendor/tree-sitter-go/src", &out.join("go/src"), 6);
    source.file("crates/vendor/tree-sitter-go/src/parser.c");
    let mut parsers = source.text("crates/ast/src/language/parsers.rs");
    parsers.replace("tree_sitter_go::LANGUAGE.into()",
        "unsafe { tree_sitter_language::LanguageFn::from_raw(tree_sitter_go) }.into()");
    parsers.replace("pub fn language_go() -> TSLanguage {",
        "unsafe extern \"C\" { fn tree_sitter_go() -> *const (); }\n\
         pub fn language_go() -> TSLanguage {");
    stage(ast.join("language/parsers.rs"), parsers.code);
    #[cfg(not(test))]
    cc::Build::new().include(out.join("go/src"))
        .file(out.join("go/src/parser.c")).compile("omp_pinned_go_grammar");
}
