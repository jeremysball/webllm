#![allow(dead_code, unused_imports)] // Only the parser entry points are exported from the pinned modules.

extern crate alloc;

use std::cell::RefCell;

include!(concat!(env!("OUT_DIR"), "/pinned.rs"));

thread_local! {
    static INPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn input(length: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|input| {
        input.resize(length, 0);
        input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn analyze(zsh: bool) -> usize {
    INPUT.with_borrow(|input| {
        let input = str::from_utf8(input).expect("approval input must be UTF-8");
        let dialect = if zsh { approval::ApprovalDialect::Zsh } else { approval::ApprovalDialect::Bash };
        let analysis = approval::analyze_approval(input, dialect);
        OUTPUT.with_borrow_mut(|output| {
            output.clear();
            serde_json::to_writer(&mut *output, &analysis).expect("approval JSON");
            output.len()
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn repair_heredoc() -> usize {
    INPUT.with_borrow(|input| {
        OUTPUT.with_borrow_mut(|output| {
            *output = bash::syntax::repair_heredoc_continuations(input).unwrap_or_default();
            output.len()
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn output() -> *const u8 {
    OUTPUT.with_borrow(|output| output.as_ptr())
}
