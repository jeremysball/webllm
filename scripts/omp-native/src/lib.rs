use std::cell::RefCell;

extern crate self as omp_web;

pub mod entities {
    include!(concat!(env!("OUT_DIR"), "/entities.rs"));
}

mod text {
    include!(concat!(env!("OUT_DIR"), "/text.rs"));
}

mod keys {
    include!(concat!(env!("OUT_DIR"), "/keys.rs"));
}

#[allow(dead_code)]
mod diff {
    include!(concat!(env!("OUT_DIR"), "/diff.rs"));
}

#[allow(dead_code)]
mod mermaid {
    include!(concat!(env!("OUT_DIR"), "/mermaid.rs"));
}

mod fuzzy;

#[allow(dead_code)]
mod utils {
    include!(concat!(env!("OUT_DIR"), "/utils.rs"));
}

#[derive(Default)]
struct Exchange {
    input: Vec<u16>,
    result: Vec<u16>,
}

thread_local! {
    static EXCHANGE: RefCell<Exchange> = RefCell::default();
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_input(length: usize) -> *mut u16 {
    EXCHANGE.with_borrow_mut(|x| {
        x.input.resize(length, 0);
        x.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn result_ptr() -> *const u16 {
    EXCHANGE.with_borrow(|x| x.result.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn result_len() -> usize {
    EXCHANGE.with_borrow(|x| x.result.len())
}

struct Words<'a>(&'a mut Vec<u16>);

impl Words<'_> {
    fn push(&mut self, n: u32) {
        self.0.extend([n as u16, (n >> 16) as u16]);
    }

    fn string(&mut self, text: &[u16]) {
        self.push(text.len() as u32);
        self.0.extend_from_slice(text);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn set_jamo(value: u8) {
    text::set_hangul_compat_jamo_width_override(value);
}

#[unsafe(no_mangle)]
pub extern "C" fn width(tab_width: u32) -> usize {
    EXCHANGE.with_borrow(|x| {
        text::visible_width_u16(&x.input, text::clamp_tab_width_for_ops(tab_width))
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn slice(start: usize, length: usize, strict: bool, tab_width: u32) -> usize {
    EXCHANGE.with_borrow_mut(|x| {
        let (out, width) = text::slice_with_width_impl(
            &x.input, start, length, strict, text::clamp_tab_width_for_ops(tab_width),
        );
        x.result = text::build_utf16_string(out);
        width
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn truncate(max: usize, ellipsis: u8, pad: bool, tab_width: u32) -> bool {
    let ellipsis = match ellipsis {
        0 => text::Ellipsis::Unicode,
        1 => text::Ellipsis::Ascii,
        2 => text::Ellipsis::Omit,
        _ => panic!("invalid ellipsis"),
    };
    EXCHANGE.with_borrow_mut(|x| {
        let cut = text::truncate_to_width_impl(
            &x.input, max, ellipsis, pad, text::clamp_tab_width_for_ops(tab_width),
        );
        if let Some(cut) = cut {
            x.result = cut;
            true
        } else {
            false
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn wrap(width: usize, tab_width: u32) {
    EXCHANGE.with_borrow_mut(|x| {
        let lines = text::wrap_text_with_ansi_impl(&x.input, width, text::clamp_tab_width_for_ops(tab_width));
        x.result.clear();
        let mut out = Words(&mut x.result);
        for line in lines {
            out.string(&text::build_utf16_string(line));
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn extract(before_end: usize, after_start: usize, after_len: usize, strict: bool, tab_width: u32) {
    EXCHANGE.with_borrow_mut(|x| {
        let (before, before_width, after, after_width) = text::extract_segments_impl(
            &x.input, before_end, after_start, after_len, strict, text::clamp_tab_width_for_ops(tab_width),
        );
        x.result.clear();
        let mut out = Words(&mut x.result);
        out.push(before_width as u32);
        out.push(after_width as u32);
        out.string(&text::build_utf16_string(before));
        out.string(&text::build_utf16_string(after));
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn parse_key(kitty: bool) -> bool {
    EXCHANGE.with_borrow_mut(|x| {
        let data = String::from_utf16_lossy(&x.input);
        let Some(key) = keys::parse_key_inner(data.as_bytes(), kitty) else {
            return false;
        };
        x.result.clear();
        x.result.extend(key.encode_utf16());
        true
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn matches_key(split: usize, kitty: bool) -> bool {
    EXCHANGE.with_borrow(|x| {
        let (data, key) = x.input.split_at(split);
        let data = String::from_utf16_lossy(data);
        let key = String::from_utf16_lossy(key);
        keys::matches_key_inner(data.as_bytes(), &key, kitty)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn matches_legacy(split: usize) -> bool {
    EXCHANGE.with_borrow(|x| {
        let (data, key) = x.input.split_at(split);
        let data = String::from_utf16_lossy(data);
        let key = String::from_utf16_lossy(key);
        keys::matches_legacy(data.as_bytes(), &key)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn parse_kitty() -> bool {
    EXCHANGE.with_borrow_mut(|x| {
        let data = String::from_utf16_lossy(&x.input);
        let Some(parsed) = keys::parsed_kitty(data.as_bytes()) else {
            return false;
        };
        x.result.clear();
        let mut out = Words(&mut x.result);
        for field in parsed {
            out.push(field as u32);
        }
        true
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn matches_kitty(codepoint: i32, modifier: u32) -> bool {
    EXCHANGE.with_borrow(|x| {
        let data = String::from_utf16_lossy(&x.input);
        keys::matches_kitty_sequence_inner(data.as_bytes(), codepoint, modifier)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn diff_changes(split: usize, by_word: bool) {
    EXCHANGE.with_borrow_mut(|x| {
        let (old, new) = x.input.split_at(split);
        let changes = if by_word {
            diff::diff_words_u16(old, new)
        } else {
            diff::diff_lines_u16(old, new)
        };
        x.result.clear();
        let mut out = Words(&mut x.result);
        for change in changes {
            out.push(change.count);
            out.push(change.added as u32 | ((change.removed as u32) << 1));
            out.string(&change.value);
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn diff_runs(split: usize, bound: u32, bounded: bool) -> bool {
    EXCHANGE.with_borrow_mut(|x| {
        let (old, new) = x.input.split_at(split);
        let old: Vec<_> = old.split(|&u| u == 10).collect();
        let new: Vec<_> = new.split(|&u| u == 10).collect();
        let (old, new) = diff::intern(&old, &new);
        let runs = if bounded {
            let Some(runs) = diff::myers_diff_within(&old, &new, bound as usize)
                else { return false };
            runs
        } else {
            diff::myers_diff(&old, &new)
        };
        x.result.clear();
        let mut out = Words(&mut x.result);
        for run in runs {
            out.push(run.count);
            out.push(run.added as u32 | ((run.removed as u32) << 1));
        }
        true
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn diff_hunks(split: usize, context: u32, has_context: bool) {
    EXCHANGE.with_borrow_mut(|x| {
        let (old, new) = x.input.split_at(split);
        let hunks = diff::structured_patch_hunks_u16(
            old, new, has_context.then_some(context),
        );
        x.result.clear();
        let mut out = Words(&mut x.result);
        for hunk in hunks {
            out.push(hunk.old_start);
            out.push(hunk.old_lines);
            out.push(hunk.new_start);
            out.push(hunk.new_lines);
            out.push(hunk.lines.len() as u32);
            for line in hunk.lines {
                out.string(&line);
            }
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn render_mermaid(split: usize) -> bool {
    EXCHANGE.with_borrow_mut(|x| {
        let code = String::from_utf16_lossy(&x.input[..split]);
        let options = String::from_utf16_lossy(&x.input[split..]);
        let art = serde_json::from_str(&options).map_err(|err| err.to_string())
            .and_then(|options| mermaid::render_mermaid_ascii(code, options));
        x.result.clear();
        match art {
            Ok(art) => {
                x.result.extend(art.encode_utf16());
                true
            }
            Err(error) => {
                x.result.extend(error.encode_utf16());
                false
            }
        }
    })
}
