#[allow(dead_code)]
#[path = "../upstream.rs"]
mod upstream;
use upstream::{Source, out_dir, stage};

fn main() {
    let source = Source::verified();
    let out = out_dir();
    let base = "crates/shell/src";
    let bash = format!("{base}/bash/");
    for (module, expected) in [("", 7), ("/parser", 6), ("/tree", 10), ("/zsh", 7)] {
        let dir = format!("{bash}syntax{module}");
        let mut count = 0;
        for (file, kind) in source.paths(&dir) {
            if kind.is_file() && file.ends_with(".rs") {
                source.copy(&file, out.join(file.strip_prefix(&bash).unwrap()));
                count += 1;
            }
        }
        assert_eq!(count, expected, "{dir}: unexpected Rust module count");
    }
    let mut approval = source.text(&format!("{base}/approval.rs"));
    let derive = "#[derive(Debug, Clone, PartialEq, Eq)]";
    let serialize = "#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]\n\
        #[serde(rename_all = \"camelCase\")]";
    for name in ["ApprovalSimpleCommand", "ApprovalAndClause", "BashApprovalAnalysis"] {
        let declaration = format!("\npub struct {name} {{");
        approval.replace(&format!("{derive}{declaration}"),
            &format!("{serialize}{declaration}"));
    }
    for (name, field, ty) in [
        ("ApprovalAndClause", "simple", "Option<ApprovalSimpleCommand>"),
        ("BashApprovalAnalysis", "single", "Option<ApprovalSimpleCommand>"),
        ("BashApprovalAnalysis", "and_chain", "Option<Vec<ApprovalAndClause>>"),
    ] {
        let line = format!("\tpub {field}: {ty},");
        let prefix = format!("\n\tpub {field}:");
        let start = approval.unique(&prefix) + 1;
        let end = start + approval.code[start..].find('\n').unwrap();
        let owner = approval.unique(&format!("\npub struct {name} {{"));
        assert!(owner < start && end < approval.block_end(owner),
            "shell approval field {field} is not in {name}");
        assert_eq!(approval.code[start..end].split_once(':').unwrap().1.trim(),
            format!("{ty},"), "unexpected type for shell approval field {field}");
        approval.code.replace_range(start..end,
            &format!("\t#[serde(skip_serializing_if = \"Option::is_none\")]\n{line}"));
    }
    stage(out.join("approval.rs"), approval.code);
    for file in ["text.rs", "wcwidth.rs"] {
        source.copy(&format!("{base}/bash/vm/zsh/{file}"), out.join(file));
    }
    stage(out.join("pinned.rs"), r#"
#[path = "approval.rs"]
mod approval;
mod bash {
    #[path = "../syntax/mod.rs"]
    pub mod syntax;
    #[path = "../text.rs"]
    mod text;
    #[path = "../wcwidth.rs"]
    mod wcwidth;
    pub(super) fn decode_zsh_dollar_quote(s: &[u8]) -> (Vec<u8>, usize) {
        let k = text::getkeystring(s, text::getkey::DOLLARS_QUOTE);
        (k.text, k.consumed)
    }
}
"#);
    std::fs::create_dir_all(out.join("bash")).unwrap();
}
