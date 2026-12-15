import {Wllama} from '@wllama/wllama';

export function createChatEngine(wasm, options) {
  return new Wllama({default:wasm},options);
}
