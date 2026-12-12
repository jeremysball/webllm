use std::{collections::BTreeSet, fs};

#[allow(dead_code)]
#[path = "../upstream.rs"]
mod upstream;
use upstream::{Source, out_dir, stage};

const MODULES: &[(&str, usize)] = &[
    ("mod.rs", 0),
    ("bpe.rs", 0),
    ("gemini4.rs", 1),
    ("gemma3.rs", 1),
    ("gemma4.rs", 1),
    ("jev.rs", 2),
    ("pretoken.rs", 0),
    ("spm.rs", 0),
    ("tables.rs", 9),
    ("claude/mod.rs", 2),
    ("claude/constants.rs", 0),
    ("claude/engine.rs", 0),
    ("claude/normalize.rs", 0),
    ("scan/mod.rs", 0),
    ("scan/cl100k.rs", 0),
    ("scan/deepseek.rs", 0),
    ("scan/kimi.rs", 0),
    ("scan/o200k.rs", 0),
    ("scan/qwen.rs", 0),
];

fn main() {
    let source = Source::verified();
    let out = out_dir();
    let native = "crates/natives";
    let mut assets = BTreeSet::new();
    for &(module, asset_count) in MODULES {
        let path = format!("src/utok/{module}");
        let text = source.text(&format!("{native}/{path}"));
        text.expect("include_bytes!", asset_count);
        let depth = module.split('/').count() + 1;
        let prefix = format!("(\"{}data/", "../".repeat(depth));
        for rest in text.code.split("include_bytes!").skip(1) {
            let asset = rest.strip_prefix(&prefix)
                .and_then(|rest| rest.split_once("\")").map(|(name, _)| name))
                .filter(|name| !name.contains('/') && name.ends_with(".bin.zst"))
                .unwrap_or_else(|| panic!("{path}: unexpected tokenizer asset include"));
            assert!(assets.insert(asset.to_owned()), "duplicate tokenizer asset: {asset}");
        }
        let file = out.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        stage(file, text.code);
    }
    for asset in assets {
        let path = format!("data/{asset}");
        let input = format!("{native}/{path}");
        if cfg!(test) {
            // Gate A checks the same asset paths without staging multi-MB tables.
            source.file(&input);
        } else {
            source.copy(&input, out.join(path));
        }
    }

    // Only the Fx helper from the native crate's general utility module is needed.
    let utils = source.text(&format!("{native}/src/utils.rs"));
    let imports = "use std::hash::{BuildHasherDefault, Hasher};";
    utils.expect(imports, 1);
    let start = utils.unique("/// Firefox/rustc Fx hash:");
    let tail = "pub(crate) type Fx = BuildHasherDefault<FxHasher>;";
    let end = utils.unique(tail) + tail.len();
    assert!(start < end - tail.len(), "unexpected OMP Fx helper order");
    stage(out.join("src/utils.rs"), format!("{imports}\n{}\n", &utils.code[start..end]));

    // #[path] preserves the upstream modules' source-relative data paths.
    stage(out.join("upstream.rs"), "#[path = \"src/utils.rs\"] mod utils;\n\
        #[allow(dead_code, unused_imports)]\n\
        #[path = \"src/utok/mod.rs\"] mod utok;\n");
}
