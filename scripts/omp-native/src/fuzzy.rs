//! Browser ABI for the upstream scorer and bounded ranking heap.

use std::cell::RefCell;

use super::{EXCHANGE, Words};

include!(concat!(env!("OUT_DIR"), "/fuzzy-find.rs"));

thread_local! {
    static INPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

pub(super) struct Ranker {
    query: FuzzyQuery,
    scratch: ScoreScratch,
    matches: TopMatches,
}

#[unsafe(no_mangle)]
pub(super) extern "C" fn prepare_fuzzy_input(capacity: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|input| {
        if input.len() < capacity {
            input.resize(capacity, 0);
        }
        input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub(super) extern "C" fn fuzzy_start(length: usize, capacity: usize) -> Option<Box<Ranker>> {
    let query = INPUT.with_borrow(|input| FuzzyQuery::new(utf8(input, length)));
    if !query.lower.is_empty() && query.normalized.is_empty() {
        return None;
    }
    Some(Box::new(Ranker { query, scratch: ScoreScratch::default(), matches: TopMatches::new(capacity) }))
}

#[unsafe(no_mangle)]
pub(super) extern "C" fn fuzzy_add(ranker: &mut Ranker, length: usize, directory: bool) {
    INPUT.with_borrow(|input| {
        let path = utf8(input, length);
        let score = score_fuzzy_path(path, directory, &ranker.query, &mut ranker.scratch);
        if score > 0 {
            ranker.matches.push(path, directory, score);
        }
    });
}

#[unsafe(no_mangle)]
pub(super) extern "C" fn fuzzy_finish(ranker: &mut Ranker) {
    let matches = std::mem::replace(&mut ranker.matches, TopMatches::new(0));
    EXCHANGE.with_borrow_mut(|exchange| {
        exchange.result.clear();
        let mut out = Words(&mut exchange.result);
        out.push(matches.total_matches());
        for entry in matches.into_sorted_matches() {
            out.push(entry.score);
            out.push(u32::from(entry.is_directory));
            let length_at = out.0.len();
            out.push(0);
            out.0.extend(entry.path.encode_utf16());
            let length = (out.0.len() - length_at - 2) as u32;
            out.0[length_at] = length as u16;
            out.0[length_at + 1] = (length >> 16) as u16;
        }
    });
}

#[unsafe(no_mangle)]
pub(super) extern "C" fn fuzzy_drop(_ranker: Box<Ranker>) {}

fn utf8(input: &[u8], length: usize) -> &str {
    std::str::from_utf8(&input[..length]).expect("fuzzy input must be UTF-8")
}
