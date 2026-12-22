import { planRuntimeTransforms } from '../runbun/transforms.mjs';
export { validateWin32Transforms } from '../runbun/win32.mjs';

export function validateRuntimeTransforms({ runtimeRoot }) {
  if (!runtimeRoot) throw Error('Gate A needs the verified Run Bun runtimeRoot');
  return [...planRuntimeTransforms(runtimeRoot).keys()];
}
