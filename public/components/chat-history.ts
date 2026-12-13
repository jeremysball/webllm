export interface SavedChat {
  messages: unknown[];
  entries: unknown[] | undefined;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function savedChatFromValue(value: unknown): SavedChat {
  if (isUnknownArray(value)) return { messages: value, entries: undefined };
  if (value && typeof value === 'object' && 'messages' in value &&
    'entries' in value) {
    const { messages, entries } = value;
    if (isUnknownArray(messages) && isUnknownArray(entries)) {
      return { messages, entries };
    }
  }
  return { messages: [], entries: undefined };
}

const ENTRY_ROLES: Record<string, true> = {
  user: true,
  assistant: true,
  tool: true,
  edit: true,
};

export function chatEntries(saved: SavedChat): unknown[] {
  if (saved.entries !== undefined) return saved.entries;
  return saved.messages.filter(entry =>
    typeof entry === 'object' && entry !== null && 'role' in entry &&
    typeof entry.role === 'string' &&
    Object.hasOwn(ENTRY_ROLES, entry.role));
}
