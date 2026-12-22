export interface ClipboardImage {
  data: Uint8Array;
  mimeType: string;
}

interface ClipboardHost {
  writeText(text: string): Promise<void>;
  readText(): Promise<string>;
  readImage(): Promise<ClipboardImage | null>;
}

declare global {
  var ompNativeClipboard: ClipboardHost | undefined;
}

function clipboard(): ClipboardHost {
  const host = globalThis.ompNativeClipboard;
  if (!host) {
    throw new Error("OMP clipboard requires the browser clipboard bridge");
  }
  return host;
}

export async function copyToClipboard(text: string): Promise<void> {
  await clipboard().writeText(text);
}

export async function readTextFromClipboard(): Promise<string> {
  return await clipboard().readText();
}

export async function readImageFromClipboard():
  Promise<ClipboardImage | null> {
  return await clipboard().readImage();
}
