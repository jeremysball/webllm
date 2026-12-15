// Fixed-operation agent CLI for Tabrun's inference testing session.
//
// Drives a local, ephemeral Chromium through the page's own Developer
// controls only: it pairs as controller (invitation in on stdin, answer
// out via an explicit TTY or FD handoff), selects the consented
// `inference` operation, fills the bounded plan textarea, runs, and
// copies the JSON receipt back out. It exposes no arbitrary script,
// shell, URL or browser-profile surface: the only URL it ever opens is
// the operator-supplied loopback preview origin, and every flag is
// validated per command before any browser or stdin is touched.
//
// Output follows AXI: TOON on stdout (data and structured errors),
// exit 0 success / 1 runtime error / 2 usage error / 130 acknowledged
// cancellation. Pairing codes are never accepted from argv, URLs or
// logs, and never written to stdout or stderr.

import {createHash} from 'node:crypto';
import {closeSync, fstatSync, openSync, writeSync} from 'node:fs';
import {readFile, stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import type {Page} from 'playwright-core';
// The page contract module is plain JS without declarations; pin the
// two functions this CLI consumes behind local types (see the contract
// header: validation and descriptive summaries only, no execution).
// @ts-ignore -- untyped JS module by design
import {isInferenceReceipt as contractIsReceipt, parseInferencePlan as contractParsePlan, summarizeInferenceRuns as contractSummarize} from '../public/inference-contract.js';

interface ContractPlan {
  version: number;
  fixture: string;
  repetitions: number;
  orderSeed: number;
  variants: Array<Record<string, number | string>>;
  steps: unknown[];
}
const parseInferencePlan = contractParsePlan as (value: unknown) => ContractPlan;
const isInferenceReceipt = contractIsReceipt as (value: unknown, expected: ContractPlan) => boolean;
const summarizeInferenceRuns = contractSummarize as
  (runs: Array<Record<string, unknown>>) => Record<string, unknown>;

// ---------------------------------------------------------------- errors

export class UsageError extends Error {
  readonly exitCode = 2;
  constructor(message: string) { super(message); this.name = 'UsageError'; }
}

export class CliError extends Error {
  readonly exitCode = 1;
  constructor(message: string) { super(message); this.name = 'CliError'; }
}

export class CancelledError extends Error {
  readonly exitCode = 130;
  constructor(message: string) { super(message); this.name = 'CancelledError'; }
}

function sanitizeReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/[^\x20-\x7E]+/g, ' ').trim().slice(0, 280);
}

// ------------------------------------------------------------------ types

export type JsonScalar = string | number | boolean | null;
export type JsonValue = JsonScalar | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export type Command = 'inventory' | 'session' | 'replay';

export interface PlanWire {
  version: 1;
  fixture: string;
  repetitions: number;
  orderSeed: number;
  variants: Array<Record<string, number | string>>;
}

export interface Receipt {
  runs: Array<Record<string, unknown>>;
  outcome?: unknown;
  [key: string]: unknown;
}

export interface CliOptions {
  origin?: string;
  headed?: boolean;
  traceOut?: string;
  planFile?: string;
  traceFile?: string;
  handoffFd?: number;
  ttyAnswer?: boolean;
  timeoutMs?: number;
}

export type ParsedArgs =
  | { type: 'help'; help: 'top' | Command }
  | { type: 'run'; command: Command; options: CliOptions };

const MAX_PLAN_FILE_BYTES = 16_384;
const MAX_PLAN_WIRE_CHARS = 1024; // matches #testing-inference-plan maxlength
const MAX_TRACE_FILE_BYTES = 1_048_576;
const MAX_RECEIPT_BYTES = 524_288;
const MAX_INVENTORY_BYTES = 262_144;
const MAX_INVITE_BYTES = 8_192;
const MAX_INVITE_READ_BYTES = 16_384;
const DEFAULT_TIMEOUT_MS = 300_000;
const MAX_TIMEOUT_MS = 600_000; // the testing grant itself
const CANCEL_ACK_MS = 15_000;

// -------------------------------------------------------------------- TOON
// Minimal encoder for the JSON data model (TOON spec §2, §5–§9, §11):
// objects by indentation, primitive arrays inline, uniform object
// arrays tabular, other arrays in list form. Strings are quoted
// exactly when §7.2 requires it; keys follow §7.3.

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isScalar(value: unknown): value is JsonScalar {
  return value === null || typeof value === 'string' ||
    typeof value === 'number' || typeof value === 'boolean';
}

function numberText(value: number): string {
  if (!Number.isFinite(value)) return 'null';
  if (Object.is(value, -0)) return '0';
  return String(value);
}

const NUMERIC_LIKE = /^[+-]?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;
const UNQUOTED_KEY = /^[A-Za-z_][A-Za-z0-9_.]*$/;

function needsQuote(text: string): boolean {
  return text === '' ||
    text.startsWith(' ') || text.startsWith('\t') ||
    text.endsWith(' ') || text.endsWith('\t') ||
    text === 'true' || text === 'false' || text === 'null' ||
    NUMERIC_LIKE.test(text) ||
    /[:",\\[\]{}\u0000-\u001F]/.test(text) ||
    text.startsWith('-') || text.startsWith('#');
}

function quoteText(text: string): string {
  const escaped = text
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/[\u0000-\u001F]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  return '"' + escaped + '"';
}

function keyText(key: string): string {
  return UNQUOTED_KEY.test(key) ? key : quoteText(key);
}

function scalarText(value: JsonScalar): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return numberText(value);
  return needsQuote(value) ? quoteText(value) : value;
}

function tabularFields(items: JsonValue[]): string[] | null {
  if (items.length === 0) return null;
  const first = items[0];
  if (!isPlainObject(first)) return null;
  const fields = Object.keys(first);
  if (fields.length === 0) return null;
  for (const item of items) {
    if (!isPlainObject(item)) return null;
    if (Object.keys(item).length !== fields.length) return null;
    for (const field of fields) {
      if (!Object.hasOwn(item, field) || !isScalar(item[field])) return null;
    }
  }
  return fields;
}

function encodeField(
  key: string, value: JsonValue, depth: number, lines: string[], firstPrefix?: string,
): void {
  const pad = '  '.repeat(depth);
  const head = firstPrefix ?? pad;
  const name = keyText(key);
  if (isScalar(value)) {
    lines.push(`${head}${name}: ${scalarText(value)}`);
    return;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) { lines.push(`${head}${name}: []`); return; }
    const fields = tabularFields(value);
    if (fields) {
      lines.push(`${head}${name}[${value.length}]{${fields.map(keyText).join(',')}}:`);
      for (const item of value) {
        const row = item as Record<string, JsonValue>;
        lines.push('  '.repeat(depth + 1) + fields.map(f => scalarText(row[f] as JsonScalar)).join(','));
      }
      return;
    }
    if (value.every(isScalar)) {
      lines.push(`${head}${name}[${value.length}]: ${value.map(scalarText).join(',')}`);
      return;
    }
    lines.push(`${head}${name}[${value.length}]:`);
    for (const item of value) encodeListItem(item, depth + 1, lines);
    return;
  }
  const entries = Object.entries(value);
  lines.push(`${head}${name}:`);
  for (const [childKey, childValue] of entries) encodeField(childKey, childValue, depth + 1, lines);
}

function encodeListItem(item: JsonValue, depth: number, lines: string[]): void {
  const pad = '  '.repeat(depth);
  if (isScalar(item)) { lines.push(`${pad}- ${scalarText(item)}`); return; }
  if (Array.isArray(item)) {
    if (item.length === 0) { lines.push(`${pad}- []`); return; }
    const fields = tabularFields(item);
    if (fields) {
      lines.push(`${pad}- [${item.length}]{${fields.map(keyText).join(',')}}:`);
      for (const row of item) {
        const rec = row as Record<string, JsonValue>;
        lines.push('  '.repeat(depth + 1) + fields.map(f => scalarText(rec[f] as JsonScalar)).join(','));
      }
      return;
    }
    if (item.every(isScalar)) {
      lines.push(`${pad}- [${item.length}]: ${item.map(scalarText).join(',')}`);
      return;
    }
    lines.push(`${pad}- [${item.length}]:`);
    for (const child of item) encodeListItem(child, depth + 1, lines);
    return;
  }
  const entries = Object.entries(item);
  if (entries.length === 0) { lines.push(`${pad}-`); return; }
  entries.forEach(([key, value], index) => {
    if (index === 0) encodeField(key, value, depth + 1, lines, `${pad}- `);
    else encodeField(key, value, depth + 1, lines);
  });
}

export function toTOON(value: JsonValue): string {
  if (isScalar(value)) return scalarText(value);
  const lines: string[] = [];
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const fields = tabularFields(value);
    if (fields) {
      lines.push(`[${value.length}]{${fields.map(keyText).join(',')}}:`);
      for (const item of value) {
        const row = item as Record<string, JsonValue>;
        lines.push('  ' + fields.map(f => scalarText(row[f] as JsonScalar)).join(','));
      }
      return lines.join('\n');
    }
    if (value.every(isScalar)) return `[${value.length}]: ${value.map(scalarText).join(',')}`;
    lines.push(`[${value.length}]:`);
    for (const item of value) encodeListItem(item, 1, lines);
    return lines.join('\n');
  }
  for (const [key, child] of Object.entries(value)) encodeField(key, child, 0, lines);
  return lines.join('\n');
}

// ------------------------------------------------------------------ origin

function isLoopbackIPv4(host: string): boolean {
  const match = /^127\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/.exec(host);
  if (!match) return false;
  return match.slice(1).every(part => Number(part) <= 255);
}

export function validateOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new UsageError('--origin must be a valid URL.'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UsageError('--origin must use http or https.');
  }
  if (url.username !== '' || url.password !== '') {
    throw new UsageError('--origin must not carry credentials.');
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host !== 'localhost' && host !== '::1' && !isLoopbackIPv4(host)) {
    throw new UsageError('--origin must be loopback (localhost, 127.0.0.0/8 or ::1).');
  }
  if (url.search !== '' || url.hash !== '') {
    throw new UsageError('--origin must not carry a query or fragment.');
  }
  if (url.pathname === '/wllama') url.pathname = '/wllama/';
  if (!url.pathname.startsWith('/wllama/')) {
    throw new UsageError('--origin path must be the Tabrun preview under /wllama/.');
  }
  return url.href;
}

// ------------------------------------------------------------ pairing codes

const SIGNAL_CODE = /^TABRUN1\.[A-Za-z0-9_-]+$/;

export function validateSignalCode(value: string): string {
  const code = value.trim();
  if (code.length === 0 || code.length > MAX_INVITE_BYTES || !SIGNAL_CODE.test(code)) {
    throw new UsageError('expected a TABRUN1 pairing code on stdin.');
  }
  return code;
}

export async function readBoundedStream(
  stream: AsyncIterable<Uint8Array>, maxBytes: number,
): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new UsageError(`stdin exceeds ${maxBytes} bytes.`);
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') throw new UsageError('stdin is empty; expected a pairing code.');
  return text;
}

// -------------------------------------------------------------------- plans

function validatePlanValue(raw: unknown): { wire: PlanWire } {
  let parsed: ReturnType<typeof parseInferencePlan>;
  try {
    parsed = parseInferencePlan(raw);
  } catch (error) {
    throw new UsageError(`invalid plan: ${sanitizeReason(error)}`);
  }
  const wire: PlanWire = {
    version: 1,
    fixture: parsed.fixture,
    repetitions: parsed.repetitions,
    orderSeed: parsed.orderSeed,
    variants: parsed.variants.map(v => ({...v})),
  };
  return {wire};
}

function parseJsonBounded(text: string, maxBytes: number, label: string, ErrorType: typeof UsageError | typeof CliError): unknown {
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new ErrorType(`${label} exceeds ${maxBytes} bytes.`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ErrorType(`${label} is not valid JSON.`);
  }
}

export function parsePlanText(text: string): { wire: PlanWire } {
  const raw = parseJsonBounded(text, MAX_PLAN_FILE_BYTES, 'plan file', UsageError);
  return validatePlanValue(raw);
}

export function serializePlan(wire: PlanWire): string {
  const text = JSON.stringify(wire);
  if (text.length > MAX_PLAN_WIRE_CHARS) {
    throw new UsageError(`plan exceeds ${MAX_PLAN_WIRE_CHARS} characters when serialized.`);
  }
  return text;
}

const TRACE_WRAPPER_KEYS = ['traceVersion', 'version', 'plan', 'receipt'];
const APP_TRACE_KEYS = ['version','kind','plan','model','runtime','runs','unavailable','contention','pairs','summary'];

export function parsePlanFromTraceText(text: string): PlanWire {
  const raw = parseJsonBounded(text, MAX_TRACE_FILE_BYTES, 'trace file', UsageError);
  if (!isPlainObject(raw)) throw new UsageError('trace file must hold a plan object.');
  if (Object.hasOwn(raw, 'plan')) {
    const keys = raw.kind === 'cached-chat-inference' || raw.kind === 'cached-omp-inference' ?
      APP_TRACE_KEYS : TRACE_WRAPPER_KEYS;
    for (const key of Object.keys(raw)) {
      if (!keys.includes(key)) {
        throw new UsageError('trace file carries unknown fields; only its plan is ever sent.');
      }
    }
    if (Object.hasOwn(raw, 'traceVersion') && raw.traceVersion !== 1) {
      throw new UsageError('unsupported traceVersion (expected 1).');
    }
    if (Object.hasOwn(raw, 'version') && raw.version !== 1) {
      throw new UsageError('unsupported trace version (expected 1).');
    }
    return validatePlanValue(raw.plan).wire;
  }
  if (Object.hasOwn(raw, 'fixture') || Object.hasOwn(raw, 'variants') || Object.hasOwn(raw, 'version')) {
    return validatePlanValue(raw).wire;
  }
  throw new UsageError('trace file has no plan: expected a bare plan or {traceVersion: 1, plan, receipt}.');
}

// -------------------------------------------------------- receipt/inventory

export function parseReceiptText(text: string, plan: PlanWire): Receipt {
  const raw = parseJsonBounded(text, MAX_RECEIPT_BYTES, 'inference receipt', CliError);
  if (!isPlainObject(raw) || !isInferenceReceipt(raw,parseInferencePlan(plan))) {
    throw new CliError('inference receipt does not match the submitted plan.');
  }
  if (typeof raw.error === 'string') return {...raw,runs:[{error:raw.error}],outcome:'failed'};
  return raw as Receipt;
}

export function compareReceipts(receipt: Receipt, baseline: Receipt): JsonObject {
  const pairs: JsonObject[] = [];
  const metrics = ['ttftMs','decodeMs','decodeTokensPerSecond','prefillMs'];
  for (const [i,run] of receipt.runs.entries()) {
    const before = baseline.runs[i];
    if (!before || before.error || run.error || !isPlainObject(run.timing) ||
        !isPlainObject(before.timing) || !isPlainObject(run.applied) ||
        !isPlainObject(before.applied) || Object.keys(run.applied).length !== Object.keys(before.applied).length ||
        Object.entries(run.applied).some(([key,value]) =>
          (before.applied as Record<string,unknown>)[key] !== value)) continue;
    const row: JsonObject = {run:i + 1,variant:typeof run.variant === 'number' ? run.variant : null};
    for (const metric of metrics) {
      const old = before.timing[metric], current = run.timing[metric];
      if (typeof old === 'number' && typeof current === 'number') row[metric] = current - old;
    }
    if (Object.keys(row).length > 2) pairs.push(row);
  }
  return {kind:'replay-minus-baseline',pairs,uncomparedRuns:receipt.runs.length - pairs.length};
}

function replayBaseline(text: string, plan: PlanWire): Receipt | undefined {
  const raw: unknown = JSON.parse(text);
  if (!isPlainObject(raw)) return;
  const report = raw.receipt ?? (Object.hasOwn(raw,'kind') ? raw : undefined);
  if (isPlainObject(report) && isInferenceReceipt(report,parseInferencePlan(plan)) &&
      Array.isArray(report.runs)) return report as Receipt;
}

export function parseInventoryText(text: string): JsonObject {
  const raw = parseJsonBounded(text, MAX_INVENTORY_BYTES, 'inference inventory', CliError);
  if (!isPlainObject(raw)) throw new CliError('inference inventory is not an object.');
  if (raw.version !== 1) throw new CliError('unsupported inference inventory version.');
  return raw as JsonObject;
}

const RUN_DETAIL_KEYS = [
  'variant', 'fixture', 'status', 'outcome', 'error', 'finishReason',
  'outputTokens', 'promptTokens', 'tokensPerSecond', 'ttftMs', 'decodeMs', 'totalMs',
];

function truncateText(text: string, max = 120): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 3)}... (${text.length} chars total)`;
}

function detailRow(run: Record<string, unknown>): JsonObject {
  const row: JsonObject = {};
  const put = (key: string) => {
    const value = run[key];
    if (typeof value === 'string') row[key] = truncateText(value);
    else if (typeof value === 'number' || typeof value === 'boolean' || value === null) row[key] = value;
  };
  for (const key of RUN_DETAIL_KEYS) if (Object.hasOwn(run, key)) put(key);
  for (const key of Object.keys(run)) {
    if (!RUN_DETAIL_KEYS.includes(key)) put(key);
  }
  return row;
}

export function summarizeReceipt(receipt: Receipt): JsonObject {
  const runs = receipt.runs;
  const failedRuns = runs.filter(run =>
    (typeof run.error === 'string' && run.error !== '') ||
    run.status === 'failed' || run.outcome === 'failed').length;
  const out: JsonObject = {
    outcome: failedRuns > 0 ? 'failed' :
      typeof receipt.outcome === 'string' ? truncateText(receipt.outcome) : 'done',
    runs: runs.length,
    failedRuns,
  };
  try {
    out.summary = summarizeInferenceRuns(runs.map(run => {
      const timing = isPlainObject(run.timing) ? run.timing : {};
      const tokens = isPlainObject(run.tokens) ? run.tokens : {};
      return {...run,outputTokens:tokens.generated ?? run.outputTokens,
        tokensPerSecond:timing.decodeTokensPerSecond ?? run.tokensPerSecond,
        ttftMs:timing.ttftMs ?? run.ttftMs,decodeMs:timing.decodeMs ?? run.decodeMs};
    })) as unknown as JsonObject;
  } catch { /* descriptive summary is best-effort; the receipt stands */ }
  const detail = runs.map(run => {
    const row = detailRow(run);
    if (isPlainObject(run.applied)) row.applied = detailRow(run.applied);
    if (isPlainObject(run.configured)) row.configured = detailRow(run.configured);
    if (isPlainObject(run.requested)) row.requested = detailRow(run.requested);
    if (isPlainObject(run.timing)) row.timing = detailRow(run.timing);
    if (Array.isArray(run.fallbacks)) row.fallbacks = run.fallbacks.filter(x => typeof x === 'string');
    if (isPlainObject(run.reference)) row.reference = detailRow(run.reference);
    if (isPlainObject(run.parity)) row.parity = detailRow(run.parity);
    return row;
  });
  if (detail.length > 0) out.detail = detail;
  return out;
}

export function summarizeInventory(inv: JsonObject): JsonObject {
  const out: JsonObject = {version: inv.version as JsonValue};
  if (isPlainObject(inv.backend)) {
    const backend: JsonObject = {};
    for (const key of ['engine', 'device', 'runtimeVersion']) {
      const value = inv.backend[key];
      if (typeof value === 'string') backend[key] = value;
    }
    if (Object.keys(backend).length > 0) out.backend = backend;
  }
  if (isPlainObject(inv.model)) {
    if (typeof inv.model.id === 'string') out.modelId = inv.model.id;
    if (typeof inv.model.bytes === 'number') out.modelBytes = inv.model.bytes;
    if (typeof inv.model.quantization === 'string') out.modelQuantization = inv.model.quantization;
  }
  if (isPlainObject(inv.limits)) {
    const limits: JsonObject = {};
    for (const key of ['maxVariants', 'maxRepetitions', 'maxRuns', 'maxTokensPerRun', 'maxContext']) {
      const value = inv.limits[key];
      if (typeof value === 'number') limits[key] = value;
    }
    if (Object.keys(limits).length > 0) out.limits = limits;
  }
  if (isPlainObject(inv.fields)) out.fieldCount = Object.keys(inv.fields).length;
  if (isPlainObject(inv.fixtures)) out.fixtures = Object.keys(inv.fixtures);
  if (Array.isArray(inv.unsupported)) {
    const keys: string[] = [];
    for (const item of inv.unsupported) {
      if (isPlainObject(item) && typeof item.key === 'string') keys.push(item.key);
      else if (typeof item === 'string') keys.push(item);
    }
    if (keys.length > 0) out.unsupported = keys;
  }
  return out;
}

// --------------------------------------------------------------- trace-out

export function writeTraceOut(path: string, payload: unknown): { bytes: number; sha256: string } {
  if (path.trim() === '') throw new UsageError('--trace-out needs a file path.');
  const text = JSON.stringify(payload, null, 2) + '\n';
  const buf = Buffer.from(text, 'utf8');
  let fd: number;
  try {
    fd = openSync(path, 'wx', 0o600);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') throw new CliError(`trace-out already exists; refusing to overwrite: ${path}`);
    if (code === 'ENOENT') throw new CliError(`trace-out parent directory does not exist: ${path}`);
    throw new CliError(`cannot create trace-out file: ${sanitizeReason(error)}`);
  }
  try {
    let offset = 0;
    while (offset < buf.length) offset += writeSync(fd, buf, offset, buf.length - offset, null);
  } finally {
    closeSync(fd);
  }
  return {bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex')};
}

// ------------------------------------------------------------- answer handoff

export function validateHandoffFd(value: string | number): number {
  const text = typeof value === 'number' ? String(value) : value.trim();
  if (!/^[0-9]+$/.test(text)) throw new UsageError('--handoff-fd must be an integer >= 3.');
  const fd = Number(text);
  if (fd < 3 || fd > 65535) throw new UsageError('--handoff-fd must be an integer >= 3.');
  return fd;
}

export function writeHandoff(fd: number, answer: string, identity: string): void {
  const buf = Buffer.from(JSON.stringify({answer, identity}) + '\n', 'utf8');
  let offset = 0;
  while (offset < buf.length) offset += writeSync(fd, buf, offset, buf.length - offset, null);
}

export function formatTtyPrompt(answer: string, identity: string): string {
  return [
    'Tabrun pairing answer ready.',
    'Copy the code on the next line privately to the laptop (never through chat):',
    answer,
    identity !== ''
      ? `Identity code (compare with the laptop before approving): ${identity}`
      : 'Identity code not shown by the page yet.',
    'On the laptop, paste the answer into the invitation box, compare identity codes, then approve.',
    'Waiting for laptop approval. Press Ctrl-C to abort.',
    '',
  ].join('\n');
}

// ------------------------------------------------------------------- poll

export interface PollOptions {
  timeoutMs: number;
  intervalMs?: number;
  cancelled?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  label?: string;
}

export async function pollUntil<T>(
  probe: () => Promise<T | null | undefined | false>,
  options: PollOptions,
): Promise<T> {
  const intervalMs = options.intervalMs ?? 250;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  const start = now();
  for (;;) {
    if (options.cancelled?.()) throw new CancelledError('interrupted by user.');
    const value = await probe();
    if (value) return value;
    if (options.cancelled?.()) throw new CancelledError('interrupted by user.');
    if (now() - start >= options.timeoutMs) {
      throw new CliError(
        `timed out after ${options.timeoutMs} ms${options.label ? ` waiting for ${options.label}` : ''}.`);
    }
    await sleep(intervalMs);
  }
}

// ------------------------------------------------------------- arg parsing

type FlagKind = 'value' | 'bool';
const COMMAND_FLAGS: Record<Command, Record<string, FlagKind>> = {
  inventory: {'origin': 'value', 'headed': 'bool', 'trace-out': 'value'},
  session: {
    'origin': 'value', 'headed': 'bool', 'trace-out': 'value', 'plan-file': 'value',
    'handoff-fd': 'value', 'tty-answer': 'bool', 'timeout-ms': 'value',
  },
  replay: {
    'origin': 'value', 'headed': 'bool', 'trace-out': 'value', 'trace-file': 'value',
    'handoff-fd': 'value', 'tty-answer': 'bool', 'timeout-ms': 'value',
  },
};
const FLAG_KEYS: Record<string, keyof CliOptions> = {
  'origin': 'origin', 'headed': 'headed', 'trace-out': 'traceOut',
  'plan-file': 'planFile', 'trace-file': 'traceFile', 'handoff-fd': 'handoffFd',
  'tty-answer': 'ttyAnswer', 'timeout-ms': 'timeoutMs',
};
const COMMANDS: Command[] = ['inventory', 'session', 'replay'];

function validFlagsText(command: Command): string {
  return [...Object.keys(COMMAND_FLAGS[command]), '--help'].map(f => `--${f}`).join(', ');
}

export function parseArgs(argv: string[]): ParsedArgs {
  const first = argv[0];
  if (first === '--help' || first === '-h') return {type: 'help', help: 'top'};
  if (first === undefined) throw new UsageError('a command is required: inventory, session or replay.');
  if (first.startsWith('-')) {
    throw new UsageError(`unknown flag ${first.split('=')[0]}. Commands: inventory, session, replay (see --help).`);
  }
  if (!COMMANDS.includes(first as Command)) {
    throw new UsageError('unknown command. Expected one of: inventory, session, replay (see --help).');
  }
  const command = first as Command;
  if (argv.slice(1).some(token => token === '--help' || token === '-h')) {
    return {type: 'help', help: command};
  }
  const specs = COMMAND_FLAGS[command];
  const raw: Record<string, string | true> = {};
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i] as string;
    if (!token.startsWith('--')) {
      throw new UsageError(
        `unexpected positional argument for '${command}' (pairing codes belong on stdin, never argv). Valid flags: ${validFlagsText(command)}.`);
    }
    const eq = token.indexOf('=');
    const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
    const attached = eq >= 0 ? token.slice(eq + 1) : undefined;
    const kind = specs[name];
    if (kind === undefined) {
      throw new UsageError(`unknown flag --${name} for '${command}'. Valid flags: ${validFlagsText(command)}.`);
    }
    if (Object.hasOwn(raw, name)) {
      throw new UsageError(`flag --${name} given twice for '${command}'. Valid flags: ${validFlagsText(command)}.`);
    }
    if (kind === 'bool') {
      if (attached !== undefined) throw new UsageError(`flag --${name} takes no value.`);
      raw[name] = true;
    } else {
      let value = attached;
      if (value === undefined) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
          throw new UsageError(`flag --${name} needs a value. Valid flags: ${validFlagsText(command)}.`);
        }
        value = next;
        i++;
      }
      if (value === '') throw new UsageError(`flag --${name} needs a value.`);
      raw[name] = value;
    }
  }
  const options: CliOptions = {};
  if (typeof raw.origin !== 'string') {
    throw new UsageError(`--origin is required for '${command}'. Valid flags: ${validFlagsText(command)}.`);
  }
  options.origin = validateOrigin(raw.origin);
  if (raw.headed === true) options.headed = true;
  if (typeof raw['trace-out'] === 'string') options.traceOut = raw['trace-out'];
  if (typeof raw['timeout-ms'] === 'string') {
    const text = raw['timeout-ms'];
    if (!/^[0-9]+$/.test(text)) throw new UsageError('--timeout-ms must be an integer between 1000 and 600000.');
    const timeoutMs = Number(text);
    if (timeoutMs < 1000 || timeoutMs > MAX_TIMEOUT_MS) {
      throw new UsageError('--timeout-ms must be an integer between 1000 and 600000.');
    }
    options.timeoutMs = timeoutMs;
  }
  if (command === 'session' || command === 'replay') {
    if (typeof raw['handoff-fd'] === 'string') options.handoffFd = validateHandoffFd(raw['handoff-fd']);
    if (raw['tty-answer'] === true) options.ttyAnswer = true;
    const hasFd = options.handoffFd !== undefined;
    const hasTty = options.ttyAnswer === true;
    if (hasFd === hasTty) {
      throw new UsageError(
        `exactly one answer route is required: --handoff-fd <n>=3 or --tty-answer. Valid flags: ${validFlagsText(command)}.`);
    }
  }
  if (command === 'session') {
    if (typeof raw['plan-file'] !== 'string') {
      throw new UsageError(`--plan-file is required for 'session'. Valid flags: ${validFlagsText(command)}.`);
    }
    options.planFile = raw['plan-file'];
  }
  if (command === 'replay') {
    if (typeof raw['trace-file'] !== 'string') {
      throw new UsageError(`--trace-file is required for 'replay'. Valid flags: ${validFlagsText(command)}.`);
    }
    options.traceFile = raw['trace-file'];
  }
  return {type: 'run', command, options};
}

// -------------------------------------------------------------------- help

export const TOP_HELP = `tabrun-inference — fixed-operation CLI for Tabrun's inference testing session

commands:
  inventory   Read the static capability inventory from the preview page (no pairing code)
  session     Pair as controller and run one validated plan v1 through the page
  replay      Pair again and resend only the plan from a bounded trace file

Run '<this file> <command> --help' for that command's flags and prerequisites.

Rules (enforced, not advisory):
  --origin must be a loopback preview URL: localhost, 127.0.0.0/8 or ::1 over
  http/https, with the path under /wllama/. The paired WebRTC connection is direct.
  The pairing/invitation code travels on stdin only — never argv, URL or env —
  and is never printed. The answer leaves this process only through
  --tty-answer (/dev/tty) or --handoff-fd <n>=3. Unknown flags are rejected
  (exit 2); there is no interactive fallback and no arbitrary script, shell,
  URL or browser-profile reuse. Chromium is launched locally and ephemerally
  (CHROMIUM_PATH env selects the executable, as elsewhere in this repo).

exit codes: 0 ok · 1 runtime error · 2 usage error · 130 canceled (acknowledged)`;

export const HELP: Record<Command, string> = {
  inventory: `tabrun-inference inventory — static capability inventory, no pairing code

required:
  --origin <url>     Loopback preview base URL (localhost / 127.0.0.0/8 / ::1,
                     http/https, path under /wllama/), e.g. http://127.0.0.1:4173/wllama/
optional:
  --trace-out <path> Also write the raw inventory JSON to this new file (exclusive, mode 0600)
  --headed           Show the Chromium window instead of headless
  --help

Prerequisites: stage the built Tabrun preview on loopback on this machine.
The inventory textarea on the page is static JSON; this command only reads
it and prints a TOON summary. No code, consent or controller session needed.`,
  session: `tabrun-inference session — pair as controller and run one fixed inference plan

required:
  --origin <url>     Loopback preview base URL (localhost / 127.0.0.0/8 / ::1,
                     http/https, path under /wllama/)
  --plan-file <path> Bounded JSON plan v1: {"version":1,"fixture":"arithmetic"|"sequence"|"omp-tool",
                     "variants":[{}, ...], "repetitions"?:1-3, "orderSeed"?:uint32}
                     Only fixture names and typed variant knobs are allowed; the
                     CLI re-validates with the page contract and sends only the plan.
  exactly one answer route:
  --tty-answer       Attended: print the answer on /dev/tty for you to copy to the laptop
  --handoff-fd <n>   Automation: write {"answer":...,"identity":...} as one JSON line
                     to already-open fd n (>= 3). Never stdout.
invitation:          paste privately into stdin, press Enter then Ctrl-D (no code file)
optional:
  --trace-out <path> Write {traceVersion:1, plan, receipt} to this new file
                     (exclusive create, mode 0600) for later 'replay'
  --timeout-ms <n>   1000..600000, default 300000 (approval wait and run wait)
  --headed           Show the Chromium window instead of headless
  --help

Cross-device prerequisites:
  1. Stage the built Tabrun preview on loopback on THIS machine (Sisyphus) and
     pass its /wllama/ URL as --origin. The laptop does not need this URL.
  2. On the laptop: open Tabrun, Settings -> Developer, 'Start testing session',
     and share the invitation privately (QR or manual code). Pipe that code to
     this CLI's stdin. This CLI joins as controller through the same page.
  3. Get the answer back to the laptop: with --tty-answer, copy the code shown
     on the terminal into the laptop invitation box; with --handoff-fd, the
     parent process reads the JSON line from fd n and delivers it the same way.
  4. On the laptop compare the identity code with the one delivered here, tick
     'Also allow cached K2 Chat and OMP provider tests on public fixtures' (explicit consent,
     default off), then Approve. Only then does the controller page offer the
     'inference' operation; without that tick this CLI stops with an error.
  5. Ctrl-C during a run asks the page to cancel and waits for its distinct
     canceled acknowledgment before disconnecting (exit 130).

The model must already be cached on the laptop; this CLI never downloads
weights, never touches Chat settings, and leaves no browser profile behind.
exit codes: 0 receipt printed · 1 runtime error · 2 usage error · 130 canceled`,
  replay: `tabrun-inference replay — resend only the plan from a bounded trace

required:
  --origin <url>     Loopback preview base URL (see 'session --help')
  --trace-file <path> Bounded trace holding a plan: either a bare plan v1 object or
                     {traceVersion:1, plan:{...}, receipt:{...}} as written by
                     --trace-out. Only the validated plan is sent to the page;
                     receipt and any other trace content are stripped, never sent.
                     A valid previous receipt provides local descriptive deltas.
  exactly one answer route: --tty-answer or --handoff-fd <n>=3 (see 'session --help')
invitation:          read from stdin only, as for 'session'
optional:
  --trace-out <path> Write the new run's trace (exclusive create, mode 0600)
  --timeout-ms <n>   1000..600000, default 300000
  --headed           Show the Chromium window instead of headless
  --help

Pairing, laptop consent and Ctrl-C cancellation work exactly as in 'session'.`,
};

function binText(argv1: string): string {
  const absolute = argv1 === '' ? 'tabrun-inference.mts' : resolve(argv1);
  const home = homedir();
  return home !== '' && absolute.startsWith(home + '/')
    ? '~' + absolute.slice(home.length)
    : absolute;
}

export function homeText(argv1: string): string {
  const bin = binText(argv1);
  return toTOON({
    bin,
    description: 'Drive Tabrun fixed inference tests in a local Chromium session (loopback preview only, codes never on argv/stdout)',
    commands: [
      {name: 'inventory', summary: 'Read the static capability inventory (no pairing code)'},
      {name: 'session', summary: 'Pair as controller and run one validated plan'},
      {name: 'replay', summary: 'Re-pair and resend only the plan from a bounded trace'},
    ],
    help: [`Run '${bin} session --help' for flags and cross-device prerequisites.`],
  });
}

function formatError(error: CliError | UsageError, bin: string): string {
  const out: JsonObject = {error: truncateText(error.message.replace(/\s+/g, ' '), 300)};
  out.help = [`Run '${bin} --help' for commands, flags and prerequisites.`];
  return toTOON(out);
}

// ------------------------------------------------------------- browser flow

interface CancelState { requested: boolean }

async function textOf(page: Page, selector: string): Promise<string> {
  try { return (await page.locator(selector).textContent()) ?? ''; } catch { return ''; }
}

async function valueOf(page: Page, selector: string): Promise<string> {
  try { return await page.locator(selector).inputValue(); } catch { return ''; }
}

async function faultError(page: Page): Promise<CliError | null> {
  const fault = (await textOf(page, '#testing-fault')).trim();
  return fault === '' ? null : new CliError('the preview rejected the pairing exchange.');
}

async function tryDisconnect(page: Page): Promise<void> {
  try {
    const button = page.locator('#testing-disconnect');
    if (await button.isVisible().catch(() => false) && await button.isEnabled().catch(() => false)) {
      await button.click({timeout: 3000}).catch(() => undefined);
    }
  } catch { /* page may already be gone; browser close follows regardless */ }
}

async function openDeveloper(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', {name: 'Settings', exact: true});
  if (!(await dialog.isVisible().catch(() => false))) {
    await page.locator('webllm-settings-menu summary').click();
    await page.locator('#models-control').click();
  }
  await pollUntil(async () => (await dialog.isVisible().catch(() => false)) ? true : null,
    {timeoutMs: 10000, intervalMs: 100, label: 'the Settings dialog'});
  await page.locator('#settings-developer-tab').click();
  await pollUntil(async () => (await page.locator('#testing-join').isVisible().catch(() => false)) ? true : null,
    {timeoutMs: 10000, intervalMs: 100, label: 'the Developer testing controls'});
}

async function gotoPreview(page: Page, origin: string): Promise<void> {
  try {
    const response = await page.goto(origin, {waitUntil: 'domcontentloaded'});
    if (!response?.ok() || page.url() !== origin) throw new Error();
  } catch {
    throw new CliError('could not open the exact loopback preview (redirects are prohibited).');
  }
  await openDeveloper(page);
}

async function runInventoryPage(page: Page, origin: string): Promise<JsonObject> {
  await gotoPreview(page, origin);
  const text = await pollUntil(async () => {
    const value = await valueOf(page, '#testing-inference-inventory');
    return value.trim() === '' ? null : value;
  }, {timeoutMs: 30000, intervalMs: 200, label: 'the static inference inventory'});
  return parseInventoryText(text);
}

interface SessionDeps {
  invite: string;
  planText: string;
  deliver: (answer: string, identity: string) => Promise<void>;
  timeoutMs: number;
  cancelState: CancelState;
}

async function runSessionPage(page: Page, origin: string, deps: SessionDeps): Promise<string> {
  try {
    await gotoPreview(page, origin);
    const cancelled = () => deps.cancelState.requested;
    await page.locator('#testing-join').click();
    await pollUntil(async () => {
      const fault = await faultError(page);
      if (fault) throw fault;
      return (await page.locator('#testing-incoming').isVisible().catch(() => false)) ? true : null;
    }, {timeoutMs: 10000, intervalMs: 150, cancelled, label: 'the pairing code input'});

    try {
      await page.locator('#testing-incoming').evaluate((input,{invite,url}) => {
        if (location.href !== url || !(input instanceof HTMLTextAreaElement))
          throw new Error('Unexpected pairing page');
        input.value = invite;
      },{invite:deps.invite,url:origin});
      await page.locator('#testing-exchange').click();
    } catch {
      throw new CliError('could not submit the invitation to the exact loopback preview.');
    }
    const answer = await pollUntil(async () => {
      const fault = await faultError(page);
      if (fault) throw fault;
      if (page.url() !== origin) throw new CliError('the loopback preview changed during pairing.');
      const value = await valueOf(page, '#testing-outgoing');
      return value.trim() === '' ? null : validateSignalCode(value.trim());
    }, {timeoutMs: 30000, intervalMs: 200, cancelled, label: 'the pairing answer'});

    const identity = await pollUntil(async () => {
      const value = (await textOf(page, '#testing-identity')).trim();
      return /^[a-f0-9]{4}( [a-f0-9]{4}){7}$/.test(value) ? value : null;
    }, {timeoutMs:5000,intervalMs:150,cancelled,label:'the controller identity'});
    await deps.deliver(answer, identity);

    await pollUntil(async () => {
      const fault = await faultError(page);
      if (fault) throw fault;
      const state = await textOf(page, '#testing-state');
      return /approved/i.test(state) ? state : null;
    }, {timeoutMs: deps.timeoutMs, intervalMs: 300, cancelled, label: 'laptop approval (consent tick + Approve)'});

    const offered = await page.locator('#testing-operation option[value="inference"]').count()
      .catch(() => 0);
    if (offered === 0) {
      throw new CliError(
        'the laptop grant does not offer the inference operation; on the laptop, tick ' +
        "'Also allow cached K2 Chat and OMP provider tests on public fixtures' before approving (consent is default-off).");
    }
    await page.locator('#testing-operation').selectOption('inference');
    await page.locator('#testing-inference-plan').fill(deps.planText);
    await pollUntil(async () => {
      const fault = await faultError(page);
      if (fault) throw fault;
      return (await page.locator('#testing-run').isEnabled().catch(() => false)) ? true : null;
    }, {timeoutMs: 10000, intervalMs: 200, cancelled, label: 'the Run button'});

    await page.locator('#testing-run').click();
    let cancelRequestedAt: number | null = null;
    let cancelSent = false;
    const receiptText = await pollUntil(async () => {
      const state = await page.locator('#testing-result').getAttribute('data-run-outcome');
      if (state === 'canceled') {
        if (cancelSent) throw new CancelledError('run cancellation acknowledged by the laptop.');
        throw new CliError('the laptop canceled the run before the controller requested cancellation.');
      }
      if (state === 'interrupted') throw new CliError('grant interrupted before the laptop confirmed a result.');
      if (state === 'failed') throw new CliError('the laptop rejected the run or returned an invalid receipt.');
      if (state === 'done') return await valueOf(page,'#testing-inference-receipt') || null;
      if (deps.cancelState.requested) {
        if (cancelRequestedAt === null) {
          cancelRequestedAt = Date.now();
          const cancel = page.locator('#testing-cancel');
          if (await cancel.isEnabled().catch(() => false)) {
            cancelSent = await cancel.click().then(() => true, () => false);
          }
        } else if (Date.now() - cancelRequestedAt > CANCEL_ACK_MS) {
          throw new CliError('cancel requested but the page never acknowledged it within 15 s.');
        }
      }
      return null;
    }, {timeoutMs: deps.timeoutMs, intervalMs: 300, label: 'the inference receipt'});
    return receiptText;
  } finally {
    await tryDisconnect(page);
  }
}

interface Io {
  writeOut: (text: string) => void;
  stdin: AsyncIterable<Uint8Array>;
  env: Record<string, string | undefined>;
  argv1: string;
}

function defaultIo(): Io {
  return {
    writeOut: text => { process.stdout.write(text.endsWith('\n') ? text : text + '\n'); },
    stdin: process.stdin,
    env: process.env,
    argv1: process.argv[1] ?? '',
  };
}

async function withBrowserPage<T>(
  origin: string, headed: boolean, io: Io, fn: (page: Page) => Promise<T>,
): Promise<T> {
  let chromium: typeof import('playwright-core').chromium;
  try {
    // Pairing material must not reach Playwright's call or protocol logs.
    delete process.env.DEBUG;
    delete process.env.PWDEBUG;
    ({chromium} = await import('playwright-core'));
  } catch (error) {
    throw new CliError(`playwright-core is unavailable: ${sanitizeReason(error)}`);
  }
  const executablePath = io.env.CHROMIUM_PATH || undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  try {
    browser = await chromium.launch({executablePath, headless: !headed, chromiumSandbox: true});
  } catch (error) {
    const reason = sanitizeReason(error).split(' Looks like Playwright')[0] ?? sanitizeReason(error);
    throw new CliError(
      `could not launch a local Chromium (${reason}). ` +
      'Set CHROMIUM_PATH to a Chromium executable on this machine.');
  }
  try {
    const context = await browser.newContext({serviceWorkers: 'block'});
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const base = new URL(origin);
    await page.route('**/*', async route => {
      const target = route.request().url();
      if (target.startsWith('blob:') || target.startsWith('data:')) return route.continue();
      let allowed = false;
      try {
        const parsed = new URL(target);
        allowed = parsed.origin === base.origin && parsed.pathname.startsWith('/wllama/');
      } catch { allowed = false; }
      if (!allowed) return route.abort();
      try {
        const response = await route.fetch({maxRedirects:0});
        if (response.status() >= 300 && response.status() < 400) await route.abort();
        else await route.fulfill({response});
      } catch { await route.abort().catch(() => undefined); }
    });
    return await fn(page);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

async function readBoundedFile(path: string, maxBytes: number, label: string): Promise<string> {
  let info;
  try {
    info = await stat(path);
  } catch (error) {
    throw new CliError(`cannot read ${label} file '${path}': ${sanitizeReason(error)}`);
  }
  if (!info.isFile()) throw new CliError(`${label} path is not a regular file: ${path}`);
  if (info.size > maxBytes) throw new UsageError(`${label} file exceeds ${maxBytes} bytes.`);
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    throw new CliError(`cannot read ${label} file '${path}': ${sanitizeReason(error)}`);
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new UsageError(`${label} file exceeds ${maxBytes} bytes.`);
  }
  return text;
}

// -------------------------------------------------------------------- main

export async function main(argv: string[], io: Io = defaultIo()): Promise<number> {
  const bin = binText(io.argv1);
  try {
    if (argv.length === 0) {
      io.writeOut(homeText(io.argv1));
      return 0;
    }
    const parsed = parseArgs(argv);
    if (parsed.type === 'help') {
      io.writeOut(parsed.help === 'top' ? TOP_HELP : HELP[parsed.help]);
      return 0;
    }
    const {command, options} = parsed;
    const origin = options.origin as string;
    const headed = options.headed === true;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    if (command === 'inventory') {
      const inv = await withBrowserPage(origin, headed, io,
        page => runInventoryPage(page, origin));
      const out: JsonObject = {outcome: 'done', ...summarizeInventory(inv)};
      if (options.traceOut !== undefined) {
        const written = writeTraceOut(options.traceOut, inv);
        out.traceOut = options.traceOut;
        out.traceBytes = written.bytes;
        out.traceSha256 = written.sha256;
      }
      io.writeOut(toTOON(out));
      return 0;
    }

    const traceText = command === 'replay' ?
      await readBoundedFile(options.traceFile as string, MAX_TRACE_FILE_BYTES, 'trace') : undefined;
    const wire = traceText === undefined ?
      parsePlanText(await readBoundedFile(options.planFile as string, MAX_PLAN_FILE_BYTES, 'plan')).wire :
      parsePlanFromTraceText(traceText);
    const baseline = traceText === undefined ? undefined : replayBaseline(traceText,wire);
    const planText = serializePlan(wire);

    let ttyFd: number | undefined;
    if (options.handoffFd !== undefined) {
      try {
        fstatSync(options.handoffFd);
      } catch {
        throw new UsageError(`--handoff-fd ${options.handoffFd} is not an open file descriptor on this process.`);
      }
    }
    if (options.ttyAnswer === true) {
      try {
        ttyFd = openSync('/dev/tty', 'r+');
      } catch {
        throw new CliError('could not open /dev/tty for --tty-answer; run this command in a terminal.');
      }
    }
    const deliver = async (answer: string, identity: string): Promise<void> => {
      if (options.handoffFd !== undefined) {
        writeHandoff(options.handoffFd, answer, identity);
      } else if (ttyFd !== undefined) {
        writeSync(ttyFd, formatTtyPrompt(answer, identity));
      }
    };

    const invite = validateSignalCode(await readBoundedStream(io.stdin, MAX_INVITE_READ_BYTES));
    const cancelState: CancelState = {requested: false};
    const onSignal = (): void => { cancelState.requested = true; };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    try {
      const receiptText = await withBrowserPage(origin, headed, io,
        page => runSessionPage(page, origin, {invite, planText, deliver, timeoutMs, cancelState}));
      const receipt = parseReceiptText(receiptText,wire);
      const summary = summarizeReceipt(receipt);
      const out: JsonObject = {
        outcome: summary.outcome as JsonValue,
        fixture: wire.fixture,
        runs: summary.runs as JsonValue,
        failedRuns: summary.failedRuns as JsonValue,
      };
      if (summary.summary !== undefined) out.summary = summary.summary;
      if (summary.detail !== undefined) out.detail = summary.detail;
      if (baseline) out.replay = compareReceipts(receipt,baseline);
      const exitCode = summary.outcome === 'failed' ? 1 : 0;
      if (options.traceOut !== undefined) {
        const written = writeTraceOut(options.traceOut, {traceVersion: 1, plan: wire, receipt});
        out.traceOut = options.traceOut;
        out.traceBytes = written.bytes;
        out.traceSha256 = written.sha256;
      } else if (exitCode === 0) {
        out.help = ['Rerun with --trace-out <path> to save the full receipt for replay.'];
      }
      io.writeOut(toTOON(out));
      return exitCode;
    } catch (error) {
      if (error instanceof CancelledError) {
        io.writeOut(toTOON({
          outcome: 'canceled',
          detail: truncateText(error.message.replace(/\s+/g, ' ')),
        }));
        return 130;
      }
      throw error;
    } finally {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      if (ttyFd !== undefined) {
        try { closeSync(ttyFd); } catch { /* already closed */ }
      }
    }
  } catch (error) {
    if (error instanceof UsageError) {
      io.writeOut(formatError(error, bin));
      return 2;
    }
    if (error instanceof CliError) {
      io.writeOut(formatError(error, bin));
      return 1;
    }
    io.writeOut(formatError(new CliError(sanitizeReason(error)), bin));
    return 1;
  }
}

const entryPath = process.argv[1];
if (entryPath !== undefined && import.meta.url === pathToFileURL(entryPath).href) {
  main(process.argv.slice(2)).then(
    code => { process.exitCode = code; },
    error => {
      process.stdout.write(toTOON({
        error: truncateText(sanitizeReason(error)),
      }) + '\n');
      process.exitCode = 1;
    },
  );
}
