use std::{cell::RefCell, io::Read};

include!(concat!(env!("OUT_DIR"), "/upstream.rs"));

// The pinned tokenizer's zstd calls use this pure-Rust decoder in the browser.
extern crate self as zstd;

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
#[unsafe(no_mangle)]
unsafe fn __getrandom_v03_custom(dst: *mut u8, len: usize) -> Result<(), getrandom::Error> {
    #[link(wasm_import_module = "env")]
    unsafe extern "C" {
        fn fill_random(dst: *mut u8, len: usize);
    }
    // SAFETY: getrandom provides a writable buffer of len bytes; the host
    // fills it in Wasm memory with crypto.getRandomValues.
    unsafe { fill_random(dst, len) }
    Ok(())
}

pub fn decode_all(bytes: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut output = Vec::new();
    decoder(bytes)?.read_to_end(&mut output)?;
    Ok(output)
}

fn decoder(
    bytes: &[u8],
) -> std::io::Result<ruzstd::decoding::StreamingDecoder<&[u8], ruzstd::decoding::FrameDecoder>> {
    ruzstd::decoding::StreamingDecoder::new(bytes).map_err(std::io::Error::other)
}

pub mod bulk {
    use super::*;

    pub fn decompress(bytes: &[u8], limit: usize) -> std::io::Result<Vec<u8>> {
        let mut output = Vec::with_capacity(limit);
        decoder(bytes)?.take(limit as u64 + 1).read_to_end(&mut output)?;
        if output.len() > limit {
            return Err(std::io::Error::other("zstd frame exceeds expected size"));
        }
        Ok(output)
    }
}

thread_local! {
    static INPUT: RefCell<Vec<u16>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_input(length: usize) -> *mut u16 {
    INPUT.with_borrow_mut(|input| {
        if length > input.len() {
            input.resize(length, 0);
        }
        input.as_mut_ptr()
    })
}

const ENCODINGS: [utok::Encoding; 17] = {
    use utok::Encoding::*;
    [
        O200kBase, Cl100kBase, ClaudeV3, ClaudeV47, ClaudeV5, ClaudeV5Sonnet,
        Qwen3, DeepSeekV3, KimiK2, Glm5, Qwen2, MiniMax, Llama4, Gemma3, Gemma4,
        Gemini4, Jev,
    ]
};

#[unsafe(no_mangle)]
pub extern "C" fn count_tokens(length: usize, encoding: usize) -> u32 {
    let encoding = ENCODINGS[encoding];
    if encoding == utok::Encoding::Gemma4 {
        // Rayon cannot create browser threads in the synchronous tokenizer.
        tokenizers::utils::parallelism::set_parallelism(false);
    }
    INPUT.with_borrow(|input| encoding.count(&input[..length]))
}

#[unsafe(no_mangle)]
pub extern "C" fn truncate_to_tokens(length: usize, max_tokens: u32) -> usize {
    INPUT.with_borrow(|input| utok::jev::truncate_u16(&input[..length], max_tokens))
}
