/** Up to two initials for an avatar fallback ("Ada Lovelace" → "AL", "ada" → "A"). */
export function userInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  // Array.from splits by code point, so astral characters are not cut in half.
  const initial = (part: string | undefined) => Array.from(part ?? '')[0] ?? '';
  const first = initial(parts[0]);
  const last = parts.length > 1 ? initial(parts[parts.length - 1]) : '';
  return `${first}${last}`.toUpperCase() || '?';
}
