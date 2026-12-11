import {approvedMirrorPrefix} from './asset-source-catalog.js';
import type {AssetSourcePreference} from './asset-source-catalog.js';

type PackSource = Exclude<AssetSourcePreference, {readonly kind: 'import'}>;
type OpenStorage = () => Pick<Storage, 'getItem' | 'setItem'>;

interface PreferenceResult {
  readonly preference: PackSource | undefined;
  readonly message: string;
}

// An old generic package preference never authorized an INT4 download.
const storageKey = 'k2-int4-packed-source-v1';
const openLocalStorage: OpenStorage = () => window.localStorage;

export function readInt4PackSource(
  open: OpenStorage = openLocalStorage,
): PreferenceResult {
  let value: string | null;
  try {
    value = open().getItem(storageKey);
  } catch {
    return {preference: undefined, message: 'Source storage is unavailable.'};
  }
  if (value === null || value === 'github') {
    return {preference: {kind: 'github'}, message: ''};
  }
  const prefix = approvedMirrorPrefix(value, location.origin);
  if (prefix === value) {
    return {preference: {kind: 'https', prefix}, message: ''};
  }
  return {preference: undefined,
    message: 'Saved INT4 source preference is invalid. Choose and save again.'};
}

export function saveInt4PackSource(
  form: FormData, open: OpenStorage = openLocalStorage,
): PreferenceResult {
  const kind = form.get('source');
  const prefix = kind === 'https' &&
    approvedMirrorPrefix(form.get('prefix'), location.origin);
  const preference: PackSource | undefined = kind === 'github'
    ? {kind: 'github'} : prefix ? {kind: 'https', prefix} : undefined;
  if (!preference) {
    return {preference: undefined,
      message: 'Choose GitHub or enter a valid public HTTPS mirror directory.'};
  }
  try {
    open().setItem(storageKey, preference.kind === 'https'
      ? preference.prefix : preference.kind);
  } catch {
    return {preference: undefined, message: 'Not saved: storage unavailable.'};
  }
  return {preference, message: 'INT4 source saved.'};
}
