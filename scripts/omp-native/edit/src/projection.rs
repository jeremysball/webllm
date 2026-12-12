use std::{fs::File, io::Read, path::PathBuf};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::{EditError, FileOpIntent, PathPolicy, block, description, diff_string::{
    BlockContextSource, LineDiff, generate_diff_string}, grammar, modes::{self, hashline, sloppy},
    notebook, parse_mode, store, stream_json::snapshot_from_text, summary,
    text::{normalize_to_lf, strip_bom}};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Range { start_line: u32, end_line: u32 }

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Command {
    Hash { text: String },
    Header { path: String, tag: String },
    Numbered { text: String, start_line: Option<u32> },
    Strip { lines: Vec<String> },
    Truncated { line: String },
    Count { text: String },
    Notebook { text: String, path: String },
    Description { mode: String },
    Grammar { mode: String },
    Inspect { mode: String, args: String },
    ErrorKinds,
    Generated { absolute: PathBuf, display: String },
    Inline { text: String },
    Diff { old: String, new: String, path: Option<String>, max_edits: Option<usize> },
    Block { options: block::BlockRangeOptions },
    Chain { options: block::BlockRangeOptions },
    Boundaries { code: String, lang: Option<String>, path: Option<String>, ranges: Vec<Range> },
    Warm { code: String, lang: Option<String>, path: Option<String> },
    Parse { code: String, lang: Option<String>, path: Option<String> },
    Summary {
        code: String,
        lang: Option<String>,
        path: Option<String>,
        min_body_lines: Option<u32>,
        min_comment_lines: Option<u32>,
        unfold_until_lines: Option<u32>,
        unfold_limit_lines: Option<u32>,
    },
}

fn reason(error: impl std::fmt::Display) -> String { error.to_string() }

impl Command {
    pub fn project(self) -> Result<Value, String> {
        Ok(match self {
            Self::Hash { text } => json!(store::file_hash(&normalize_to_lf(strip_bom(&text).1))),
            Self::Header { path, tag } => json!(hashline::format::format_hashline_header(&path, &tag)),
            Self::Numbered { text, start_line } => json!(hashline::format::format_numbered_lines(&text, start_line.unwrap_or(1))),
            Self::Strip { lines } => json!(hashline::prefixes::strip_hashline_prefixes(&lines)),
            Self::Truncated { line } => json!(hashline::prefixes::is_read_truncation_notice(&line)),
            Self::Count { text } => {
                let mut labels = serde_json::Map::new();
                for label in hashline::tokenizer::op_labels(&text) {
                    let count = labels.entry(label).or_insert(json!(0));
                    *count = json!(count.as_u64().unwrap() + 1);
                }
                json!(labels.into_iter().map(|(label, count)| json!({"label": label, "count": count})).collect::<Vec<_>>())
            },
            Self::Notebook { text, path } => json!(notebook::notebook_to_editable_text(&text, &path).map_err(reason)?),
            Self::Description { mode } => json!(description(parse_mode(&mode)?)),
            Self::Grammar { mode } => json!(grammar(parse_mode(&mode)?)),
            Self::ErrorKinds => json!(EditError::KINDS),
            Self::Inspect { mode, args } => {
                let engine = modes::engine_for(parse_mode(&mode)?, true, 0.95, false, 0);
                let result = engine.inspect(&snapshot_from_text(&args, false, true));
                let entries: Vec<_> = result.entries.into_iter().map(|(path, digest)| json!({"path": path, "digest": digest})).collect();
                let ops: Vec<_> = result.file_ops.into_iter().map(|op| match op {
                    FileOpIntent::Delete { path } => json!({"kind": "delete", "path": path}),
                    FileOpIntent::Move { from, to } => json!({"kind": "move", "path": from, "to": to}),
                }).collect();
                json!({"paths": result.paths, "entries": entries, "fileOps": ops})
            },
            Self::Generated { absolute, display } => json!(generated(absolute, &display)),
            Self::Inline { text } => json!(sloppy::parse::extract_inline_sloppy_regions(&text).into_iter()
                .map(|r| json!({"start": r.start, "end": r.end, "payload": r.payload})).collect::<Vec<_>>()),
            Self::Diff { old, new, path, max_edits } => {
                let context = BlockContextSource { path: path.as_deref(), ..Default::default() };
                let result = if let Some(max) = max_edits {
                    let Some(diff) = LineDiff::within(&old, &new, max) else { return Ok(Value::Null); };
                    diff.numbered(None, &context)
                } else { generate_diff_string(&old, &new, None, &context) };
                json!({"diff": result.diff, "firstChangedLine": result.first_changed_line})
            },
            Self::Block { options } => json!(block::block_range_at(options).map_err(reason)?
                .map(|range| json!({"startLine": range.start_line, "endLine": range.end_line}))),
            Self::Chain { options } => json!(block::node_chain_at(options).map_err(reason)?
                .map(|nodes| nodes.into_iter().map(|node| json!({
                    "startLine": node.start_line, "endLine": node.end_line, "kind": node.kind
                })).collect::<Vec<_>>())),
            Self::Boundaries { code, lang, path, ranges } => json!(block::enclosing_block_boundaries(
                block::EnclosingBoundaryOptions { code, lang, path, ranges: ranges.into_iter().map(|range|
                    block::LineRange { start_line: range.start_line, end_line: range.end_line }).collect() }
            ).map_err(reason)?),
            Self::Warm { code, lang, path } => {
                block::warm_parse(&code, lang.as_deref(), path.as_deref()).map_err(reason)?;
                Value::Null
            },
            Self::Parse { code, lang, path } => {
                let parsed = summary::parse_code_status(&code, lang.as_deref(), path.as_deref()).map_err(reason)?;
                json!({
                    "parsed": parsed.is_some(),
                    "language": parsed.map(|lang| lang.canonical_name()),
                })
            },
            Self::Summary {
                code, lang, path, min_body_lines, min_comment_lines,
                unfold_until_lines, unfold_limit_lines,
            } => {
                let result = summary::summarize_code(summary::SummaryOptions {
                    code, lang, path, min_body_lines, min_comment_lines,
                    unfold_until_lines, unfold_limit_lines,
                }).map_err(reason)?;
                let segments: Vec<_> = result.segments.into_iter().map(|s| json!({
                    "kind": s.kind, "startLine": s.start_line,
                    "endLine": s.end_line, "text": s.text,
                })).collect();
                json!({
                    "language": result.language, "parsed": result.parsed,
                    "elided": result.elided, "totalLines": result.total_lines,
                    "segments": segments,
                })
            },
        })
    }
}

fn generated(path: PathBuf, display: &str) -> Option<String> {
    let policy = PathPolicy { cwd: PathBuf::new(), home_dir: PathBuf::new(), url_schemes: vec![],
        url_alias_schemes: vec![], plan_writable_roots: vec![], plan_active: false, block_auto_generated: true };
    let mut head = Vec::new();
    File::open(path).ok()?.take(1024).read_to_end(&mut head).ok()?;
    policy.auto_generated_message(display, &head)
}
