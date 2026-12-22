use std::{cell::RefCell, collections::BTreeMap, str};

use syntect::parsing::{ParseState, ScopeStack};

mod core {
    include!(concat!(env!("OUT_DIR"), "/highlight.rs"));
}

#[derive(serde::Deserialize)]
struct Settings {
    lang: Option<String>,
    colors: core::HighlightColors,
}

struct Stream {
    state: Option<(ParseState, ScopeStack)>,
    colors: core::HighlightColors,
}

#[derive(Default)]
struct Exchange {
    input: Vec<u8>,
    result: String,
    last_stream: u32,
    streams: BTreeMap<u32, Stream>,
}

thread_local! {
    static EXCHANGE: RefCell<Exchange> = RefCell::default();
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_input(capacity: usize) -> *mut u8 {
    EXCHANGE.with_borrow_mut(|x| {
        x.input.resize(capacity, 0);
        x.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn result_ptr() -> *const u8 {
    EXCHANGE.with_borrow(|x| x.result.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn result_len() -> usize {
    EXCHANGE.with_borrow(|x| x.result.len())
}

#[unsafe(no_mangle)]
pub extern "C" fn supports(size: usize) -> bool {
    EXCHANGE.with_borrow(|x| core::supports_language_impl(str::from_utf8(&x.input[..size]).unwrap()))
}

#[unsafe(no_mangle)]
pub extern "C" fn languages() {
    EXCHANGE.with_borrow_mut(|x| {
        x.result = serde_json::to_string(&core::get_supported_languages()).unwrap();
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn start_stream(size: usize) -> u32 {
    EXCHANGE.with_borrow_mut(|x| {
        let settings: Settings = serde_json::from_slice(&x.input[..size]).unwrap();
        let state = settings.lang.as_deref()
            .and_then(|lang| core::find_syntax(&core::SYNTAX_SET, lang))
            .map(|syntax| (ParseState::new(syntax), ScopeStack::new()));
        x.last_stream = x.last_stream.checked_add(1).unwrap();
        x.streams.insert(x.last_stream, Stream { state, colors: settings.colors });
        x.last_stream
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn stream_supported(id: u32) -> bool {
    EXCHANGE.with_borrow(|x| x.streams[&id].state.is_some())
}

#[unsafe(no_mangle)]
pub extern "C" fn stream_chunk(id: u32, size: usize, preview: bool) {
    EXCHANGE.with_borrow_mut(|x| {
        let chunk = str::from_utf8(&x.input[..size]).unwrap();
        let stream = x.streams.get_mut(&id).unwrap();
        x.result = if preview {
            core::highlight_chunk(chunk, &mut stream.state.clone(), &stream.colors)
        } else {
            core::highlight_chunk(chunk, &mut stream.state, &stream.colors)
        };
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn stop_stream(id: u32) {
    EXCHANGE.with_borrow_mut(|x| x.streams.remove(&id));
}

#[unsafe(no_mangle)]
pub extern "C" fn warm() {
    let syntax_set = &core::SYNTAX_SET;
    for &(lang, code) in core::WARM_SNIPPETS {
        let Some(syntax) = core::find_syntax(syntax_set, lang) else { continue };
        let mut state = ParseState::new(syntax);
        for line in syntect::util::LinesWithEndings::from(code) {
            if state.parse_line(line, syntax_set).is_err() { break; }
        }
    }
}
