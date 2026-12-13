/**
 * Multiply a row-major [rows, cols] matrix by a [cols] vector.
 * Return a fresh [rows] vector. Inputs are valid, nonempty and read-only.
 */
export function matvec(
  weights: Float32Array,
  input: Float32Array,
  rows: number,
  cols: number,
): Float32Array {
  throw new Error('Implement matvec in lab/inference/matvec.ts');
}
