#[allow(dead_code)]
#[path = "../upstream.rs"]
mod upstream;
use upstream::{Source, out_dir, stage};

fn highlighter(source: &Source) -> String {
    let mut text = source.rust("crates/natives/src/highlight.rs", 2, 6);
    for binding in ["highlight_code", "warm_highlighter", "supports_language"] {
        text.remove_napi_fn(binding);
    }
    for import in [
        "use napi::{JsString, Result};\n", "use napi_derive::napi;\n",
        "use omp_shell::rayon_global_pool_available;\n", "use rayon::prelude::*;\n",
        "use crate::{\n\tjs::{self, InlineStr},\n\ttask,\n};\n",
    ] {
        text.replace(import, "");
    }
    let start = text.unique("\n#[napi]\nimpl HighlightStream {");
    text.remove(start..text.block_end(start));
    text.strip_napi_attrs(&[
        ("#[napi]\n", 2),
        ("#[napi(object)]\n", 1),
        ("\t#[napi(ts_type = \"string\")]\n", 11),
    ]);
    text.replace("pub type Color = InlineStr<48>;", "pub type Color = String;");
    text.replace("#[derive(Debug)]", "#[derive(Debug, serde::Deserialize)]");
    for function in ["highlight_chunk", "find_syntax", "supports_language_impl"] {
        text.replace(&format!("\nfn {function}"), &format!("\npub fn {function}"));
    }
    text.replace("\nstatic SYNTAX_SET:", "\npub static SYNTAX_SET:");
    text.replace("\nconst WARM_SNIPPETS:", "\npub const WARM_SNIPPETS:");
    text.code
}

fn main() {
    let source = Source::verified();
    let out = out_dir();
    let syntax_dir = "crates/natives/src/syntaxes";
    let list = source.text(&format!("{syntax_dir}/builder.rs"));
    let start = "const EXTRA_SYNTAXES: &[(&str, &str)] = &[\n";
    let block = &list.code[list.unique(start) + start.len()..];
    let (rows, _) = block.split_once("\n];").expect("unterminated EXTRA_SYNTAXES");
    list.expect("include_str!", 22);
    assert_eq!(rows.lines().count(), 22, "unexpected EXTRA_SYNTAXES row count");
    #[cfg(not(test))]
    let mut builder = two_face::syntax::extra_newlines().into_builder();
    let mut names = std::collections::BTreeSet::new();
    let mut files = std::collections::BTreeSet::new();
    for row in rows.lines() {
        let (name, file) = row.trim().strip_prefix("(\"")
            .and_then(|row| row.strip_suffix("\")),"))
            .and_then(|row| row.split_once("\", include_str!(\""))
            .unwrap_or_else(|| panic!("unsupported EXTRA_SYNTAXES row: {row}"));
        assert!(names.insert(name) && files.insert(file), "duplicate extra grammar: {row}");
        assert!(!file.contains('/') && file.ends_with(".sublime-syntax"),
            "invalid extra grammar path: {row}");
        let grammar = source.text(&format!("{syntax_dir}/{file}"));
        assert!(!grammar.code.is_empty(), "empty bundled {name} syntax");
        #[cfg(not(test))]
        builder.add(syntect::parsing::SyntaxDefinition::load_from_str(
            &grammar.code, true, Some(name),
        ).unwrap_or_else(|error| panic!("invalid bundled {name} syntax: {error}")));
    }
    #[cfg(not(test))]
    {
        let dump = out.join("syntaxes.packdump");
        syntect::dumps::dump_to_uncompressed_file(&builder.build(), &dump).unwrap();
        println!("cargo:rustc-env=OMP_SYNTAX_SET={}", dump.display());
    }
    stage(out.join("highlight.rs"), highlighter(&source));
}
