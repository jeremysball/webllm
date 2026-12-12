#![recursion_limit = "256"]

extern crate self as omp_ast;
extern crate self as omp_diff;

include!(concat!(env!("OUT_DIR"), "/pinned_edit.rs"));
include!(concat!(env!("OUT_DIR"), "/ast.rs"));
#[path = "recovery.rs"]
mod recovery;
include!(concat!(env!("OUT_DIR"), "/pinned_diff.rs"));
pub use diff_core::*;
pub use language::SupportLang;

mod driver;
mod projection;

use std::{cell::RefCell, collections::HashMap, path::{Path, PathBuf}};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::{driver::{Apply, Step}, session::SessionConfig,
    path_policy::canonical_key, text::{normalize_to_lf, strip_bom}};

#[derive(Default)]
struct Runtime {
    input: Vec<u8>,
    output: Vec<u8>,
    next: u32,
    stores: HashMap<u32, EditStore>,
    sessions: HashMap<u32, Session>,
    active: HashMap<u32, Apply>,
}

thread_local! { static RUNTIME: RefCell<Runtime> = RefCell::default(); }

#[unsafe(no_mangle)]
pub extern "C" fn reserve_input(cap: usize) -> *mut u8 {
    RUNTIME.with_borrow_mut(|runtime| {
        runtime.input.resize(cap, 0);
        runtime.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn dispatch(len: usize) -> *const u8 {
    RUNTIME.with_borrow_mut(|runtime| {
        let command = serde_json::from_slice(&runtime.input[..len]).map_err(|e| e.to_string());
        if runtime.input.capacity() > 1024 * 1024 { runtime.input = Vec::new(); }
        let result = match command.and_then(|command| runtime.dispatch(command)) {
            Ok(value) => json!({"ok": value}),
            Err(error) => json!({"error": error}),
        };
        runtime.output.clear();
        serde_json::to_writer(&mut runtime.output, &result).unwrap();
        runtime.output.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn output_len() -> usize {
    RUNTIME.with_borrow(|runtime| runtime.output.len())
}

#[unsafe(no_mangle)]
pub extern "C" fn release_output() {
    RUNTIME.with_borrow_mut(|runtime| {
        if runtime.output.capacity() > 1024 * 1024 { runtime.output = Vec::new(); }
    });
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Policy {
    cwd: PathBuf,
    mode: String,
    allow_fuzzy: bool,
    fuzzy_threshold: f64,
    enforce_seen_lines: bool,
    max_columns: usize,
    block_auto_generated: bool,
    plan_active: bool,
    url_schemes: Vec<String>,
    url_alias_schemes: Vec<String>,
    plan_writable_roots: Vec<PathBuf>,
    home_dir: PathBuf,
    raw_input: bool,
}

impl Policy {
    fn config(self) -> Result<SessionConfig, String> {
        Ok(SessionConfig {
            mode: parse_mode(&self.mode)?,
            policy: PathPolicy {
                cwd: self.cwd, home_dir: self.home_dir, url_schemes: self.url_schemes,
                url_alias_schemes: self.url_alias_schemes, plan_writable_roots: self.plan_writable_roots,
                plan_active: self.plan_active, block_auto_generated: self.block_auto_generated,
            },
            allow_fuzzy: self.allow_fuzzy, fuzzy_threshold: self.fuzzy_threshold,
            enforce_seen_lines: self.enforce_seen_lines, max_columns: self.max_columns,
            raw_input: self.raw_input,
        })
    }
}

pub fn parse_mode(mode: &str) -> Result<EditMode, String> {
    EditMode::parse(mode).ok_or_else(|| format!("Unknown edit mode: {mode}"))
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Command {
    Store,
    CloseStore { id: u32 },
    DropStore { id: u32 },
    Record { id: u32, path: PathBuf, text: String, lines: Option<Vec<u32>> },
    RecordFile { id: u32, path: PathBuf, lines: Option<Vec<u32>> },
    RecordSeen { id: u32, path: PathBuf, tag: String, lines: Vec<u32> },
    RecordBody { id: u32, path: PathBuf, tag: String, body: String },
    HeadText { id: u32, path: PathBuf },
    HeadHash { id: u32, path: PathBuf },
    ByHash { id: u32, path: PathBuf, hash: String },
    Seen { id: u32, path: PathBuf, hash: String },
    Invalidate { id: u32, path: PathBuf },
    Relocate { id: u32, from: PathBuf, to: PathBuf },
    Clear { id: u32 },
    Session { store: u32, policy: Policy },
    DropSession { id: u32 },
    Push { id: u32, delta: String },
    SetArgs { id: u32, args: String },
    Finish { id: u32 },
    Preview { id: u32 },
    Provide { id: u32, url: String, path: Option<PathBuf>, error: Option<String>, plan_writable: bool },
    ApplyUrls { id: u32 },
    Apply { id: u32, lsp_flush: bool, lsp_batch_id: Option<String> },
    Reply { id: u32, error: Option<String>, written: Option<String>, diagnostics_json: Option<String> },
    Projection { input: projection::Command },
}

fn key(path: &Path) -> Location { Location::Disk(canonical_key(path)) }

impl Runtime {
    fn next_id(&mut self) -> Result<u32, String> {
        self.next = self.next.checked_add(1).ok_or("OMP edit handle space exhausted")?;
        Ok(self.next)
    }

    fn store(&self, id: u32) -> Result<&EditStore, String> {
        self.stores.get(&id).ok_or_else(|| "Edit store is closed".to_owned())
    }

    fn session(&mut self, id: u32) -> Result<&mut Session, String> {
        self.sessions.get_mut(&id).ok_or_else(|| "Edit session is closed".to_owned())
    }

    fn dispatch(&mut self, command: Command) -> Result<Value, String> {
        Ok(match command {
            Command::Store => {
                let id = self.next_id()?;
                self.stores.insert(id, EditStore::new());
                json!(id)
            },
            Command::CloseStore { id } => {
                if let Some(store) = self.stores.remove(&id) { store.close(); }
                Value::Null
            },
            Command::DropStore { id } => { self.stores.remove(&id); Value::Null },
            Command::Record { id, path, text, lines } => json!(self.store(id)?.record(
                &key(&path), &normalize_to_lf(strip_bom(&text).1), lines.as_deref())),
            Command::RecordFile { id, path, lines } => json!(self.store(id)?.record_file(&path, lines.as_deref())),
            Command::RecordSeen { id, path, tag, lines } => {
                self.store(id)?.record_seen_lines(&key(&path), &tag, &lines);
                Value::Null
            },
            Command::RecordBody { id, path, tag, body } => {
                let lines = store::seen_lines_from_body(&body);
                if !lines.is_empty() { self.store(id)?.record_seen_lines(&key(&path), &tag, &lines); }
                Value::Null
            },
            Command::HeadText { id, path } => json!(self.store(id)?.head(&key(&path)).map(|s| s.text.to_string())),
            Command::HeadHash { id, path } => json!(self.store(id)?.head_hash(&key(&path))),
            Command::ByHash { id, path, hash } => json!(self.store(id)?.by_hash(&key(&path), &hash).map(|s| s.text.to_string())),
            Command::Seen { id, path, hash } => json!(self.store(id)?.by_hash(&key(&path), &hash)
                .and_then(|s| s.seen_lines.map(|set| set.iter().copied().collect::<Vec<_>>()))),
            Command::Invalidate { id, path } => { self.store(id)?.invalidate(&key(&path)); Value::Null },
            Command::Relocate { id, from, to } => { self.store(id)?.relocate(&key(&from), &key(&to)); Value::Null },
            Command::Clear { id } => { self.store(id)?.clear(); Value::Null },
            Command::Session { store, policy } => {
                let store = if store == 0 {
                    let store = EditStore::new();
                    store.close();
                    store
                } else { self.store(store)?.clone() };
                let id = self.next_id()?;
                self.sessions.insert(id, Session::new(policy.config()?, store));
                json!(id)
            },
            Command::DropSession { id } => {
                self.sessions.remove(&id);
                self.active.remove(&id);
                Value::Null
            },
            Command::Push { id, delta } => { self.session(id)?.push(&delta); Value::Null },
            Command::SetArgs { id, args } => { self.session(id)?.set_args_json(&args); Value::Null },
            Command::Finish { id } => { self.session(id)?.finish(); Value::Null },
            Command::Preview { id } => driver::preview(self.session(id)?),
            Command::Provide { id, url, path, error, plan_writable } => {
                let answer = UrlAnswer::from_host(&url, path, error, plan_writable);
                self.session(id)?.provide(url, answer);
                Value::Null
            },
            Command::ApplyUrls { id } => json!(self.session(id)?.begin_apply_url_targets()),
            Command::Apply { id, lsp_flush, lsp_batch_id } => {
                let session = self.sessions.remove(&id).ok_or("Edit session is closed")?;
                self.active.insert(id, Apply::new(session, ApplyRequest { lsp_flush, lsp_batch_id }));
                self.step(id)?
            },
            Command::Reply { id, error, written, diagnostics_json } => {
                let response = match (error, written) {
                    (Some(error), _) => Err(EditError::Writer(error)),
                    (None, Some(written)) => Ok(WriteResponse { written, diagnostics_json }),
                    _ => return Err("Edit writer omitted written text".to_owned()),
                };
                self.active.get_mut(&id).ok_or("No edit write is active")?.reply(response);
                self.step(id)?
            },
            Command::Projection { input } => input.project()?,
        })
    }

    fn step(&mut self, id: u32) -> Result<Value, String> {
        Ok(match self.active.get_mut(&id).ok_or("No edit write is active")?.step() {
            Step::Write(write) => json!({"write": write}),
            Step::Finished(outcome) => {
                self.active.remove(&id);
                json!({"outcome": outcome})
            },
            Step::MissingUrls(session, urls, unresolved) => {
                self.active.remove(&id);
                self.sessions.insert(id, session);
                json!({"urls": urls, "unresolved": unresolved})
            },
        })
    }
}
