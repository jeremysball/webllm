#[allow(dead_code)]
mod upstream;
use upstream::{Source, out_dir, stage};

fn width(source: &Source) -> String {
    let mut text = source.rust("crates/natives/src/text.rs", 1, 9);
    for name in [
        "wrap_text_with_ansi", "truncate_to_width", "slice_with_width",
        "extract_segments", "visible_width",
    ] {
        text.remove_napi_fn(name);
    }
    for exact in [
        "use napi::{JsString, bindgen_prelude::*};\n",
        "use napi_derive::napi;\n",
        "use crate::js;\n",
    ] {
        text.replace(exact, "");
    }
    text.strip_napi_attrs(&[("#[napi]\n", 2), ("#[napi(object)]\n", 2)]);
    text.replace_n("Utf16String", "Vec<u16>", 6);
    text.replace("Vec<u16>::from(data)", "data");
    text.replace("fn truncate_to_width_impl<'env>(\n\toriginal: JsString<'env>,",
        "pub fn truncate_to_width_impl(");
    text.replace("Either<JsString<'env>, Vec<u16>>", "Option<Vec<u16>>");
    text.replace_n("Either::A(original)", "None", 2);
    text.replace_n("Either::B(", "Some(", 3);
    for function in [
        "clamp_tab_width_for_ops", "visible_width_u16", "slice_with_width_impl",
        "wrap_text_with_ansi_impl", "extract_segments_impl", "build_utf16_string",
    ] {
        text.replace(&format!("fn {function}("), &format!("pub fn {function}("));
    }
    text.code
}

fn keys(source: &Source) -> String {
    let mut text = source.rust("crates/natives/src/keys.rs", 1, 11);
    for name in [
        "matches_kitty_sequence", "parse_key", "matches_legacy_sequence", "matches_key",
        "parse_kitty_sequence",
    ] {
        text.remove_napi_fn(name);
    }
    for exact in [
        "use napi::{JsString, Result};\n",
        "use napi_derive::napi;\n",
        "use crate::js;\n",
    ] {
        text.replace(exact, "");
    }
    text.strip_napi_attrs(&[("#[napi]\n", 1), ("#[napi(object)]\n", 1)]);
    text.code.push_str(r#"
        pub fn matches_legacy(data: &[u8], key: &str) -> bool {
            LEGACY_SEQUENCES.get(data).is_some_and(|&id| id == key)
        }
        pub fn parsed_kitty(data: &[u8]) -> Option<[i32; 5]> {
            parse_kitty_sequence_bytes(data).map(|p| [
                p.codepoint, p.shifted_key.unwrap_or(i32::MIN),
                p.base_layout_key.unwrap_or(i32::MIN), p.modifier as i32,
                optional_kitty_event_type(p.event_type).map_or(0, |e| e as i32),
            ])
        }
    "#);
    for function in ["matches_kitty_sequence_inner", "matches_key_inner", "parse_key_inner"] {
        text.replace(&format!("fn {function}("), &format!("pub fn {function}("));
    }
    text.code
}

fn mermaid(source: &Source) -> String {
    let base = "crates/natives/src/mermaid";
    let mut text = source.rust(&format!("{base}/mod.rs"), 1, 16);
    source.track_tree(base, 33);
    text.replace("use napi::bindgen_prelude::Error as NapiError;\n", "");
    text.replace("use napi_derive::napi;\n", "");
    text.strip_napi_attrs(&[
        ("#[napi]\n", 1),
        ("#[napi(object)]\n", 2),
        ("\t#[napi(ts_type = \"'TD' | 'TB' | 'LR' | 'BT' | 'RL'\")]\n", 1),
        ("\t#[napi(ts_type = \"'none' | 'auto' | 'ansi16' | 'ansi256' | 'truecolor' | 'html'\")]\n", 1),
    ]);
    text.replace("napi::Result<RenderOptions>", "Result<RenderOptions, String>");
    text.replace("napi::Result<String>", "Result<String, String>");
    text.replace("NapiError::from_reason(format!(\"unknown direction: {token}\"))",
        "format!(\"unknown direction: {token}\")");
    text.replace("NapiError::from_reason(format!(\"unknown color mode: {other}\"))",
        "format!(\"unknown color mode: {other}\")");
    text.replace("NapiError::from_reason(err.0)", "err.0");
    for name in [
        "ansi", "canvas", "class", "er", "flowchart", "lex", "sequence", "text", "xychart",
    ] {
        let path = source.file(&source.module(&format!("{base}/{name}")));
        let declaration = format!("\npub mod {name};");
        text.replace(&declaration, &format!("\n#[path = {path:?}]{declaration}"));
    }
    text.code
}

fn fuzzy_find(source: &Source) -> String {
    let text = source.text("crates/natives/src/fd.rs");
    let imports = "use std::{cmp::Ordering, collections::BinaryHeap, path::Path};";
    text.expect(imports, 1);
    let result = text.unique("pub struct FuzzyFindMatch {");
    let scoring = text.unique("/// Write the subsequence-matching form of `value`");
    let collect = text.unique("\nimpl TopMatches {");
    let native_walk = text.unique("\nstruct FuzzyFindConfig {");
    assert!(text.code[text.block_end(collect)..native_walk].trim().is_empty(),
        "fd.rs: unexpected code between TopMatches and the native walk");
    for policy in [
        "config.max_results.unwrap_or(100)",
        "hidden: config.hidden.unwrap_or(false),",
        "gitignore: config.gitignore.unwrap_or(true),",
        "skip_git: true,\n\t\tskip_node_modules: true,\n\t\tfollow_links: true,",
        "if !query.lower.is_empty() && query.normalized.is_empty()",
    ] {
        text.expect(policy, 1);
    }
    format!("{imports}\n\n{}\n\n{}", &text.code[result..text.block_end(result)],
        &text.code[scoring..native_walk])
}

fn check_workspace_policy(source: &Source) {
    // The browser walks its own VFS without loading Wasm for workspace listing.
    // Require review of the browser policy when these upstream rules change.
    let text = source.text("crates/natives/src/workspace.rs");
    for policy in [
        "const AGENTS_MD_FILENAME: &str = \"AGENTS.md\";",
        "const AGENTS_MD_MIN_DEPTH: usize = 1;",
        "const AGENTS_MD_MAX_DEPTH: usize = 4;",
        "const AGENTS_MD_LIMIT: usize = 200;",
        "const MAX_ENTRIES: usize = 100_000;",
        concat!("const EXCLUDED_DIRS: &[&str] = &[\n",
            "\t\"node_modules\",\n\t\".git\",\n\t\".next\",\n\t\"dist\",\n\t\"build\",\n",
            "\t\"target\",\n\t\".venv\",\n\t\".cache\",\n\t\".turbo\",\n",
            "\t\".parcel-cache\",\n\t\"coverage\",\n];"),
        "if component == \".DS_Store\"",
        "follow: omp_xfs::walk::Follow::Never,",
        "include_hidden: hidden.unwrap_or(false),",
        "use_gitignore: gitignore.unwrap_or(true),",
        "prune_excluded_dirs: prune_excluded_dirs.unwrap_or(true),",
        "let collect_agents_md = collect_agents_md.unwrap_or(false);",
        "let report_directory_errors = report_directory_errors.unwrap_or(false);",
    ] {
        text.expect(policy, 1);
    }
}

fn main() {
    let source = Source::verified();
    check_workspace_policy(&source);
    let out = out_dir();
    stage(out.join("text.rs"), width(&source));
    stage(out.join("diff.rs"), source.rust("crates/diff/src/lib.rs", 1, 6).code);
    stage(out.join("keys.rs"), keys(&source));
    stage(out.join("mermaid.rs"), mermaid(&source));
    stage(out.join("fuzzy-find.rs"), fuzzy_find(&source));
    stage(out.join("utils.rs"), source.rust("crates/natives/src/utils.rs", 0, 0).code);
    stage(out.join("entities.rs"), source.rust("crates/web/src/entities.rs", 1, 10).code);
}
