// API limits count Unicode code points. Native maxlength counts UTF-16 units.
export function limitText(value: string, limit: number, caret = value.length) {
  if (value.length <= limit) return value;
  // Keep the existing suffix when typing or pasting in the middle of a field.
  const suffix = value.slice(caret);
  const available = Math.max(0, limit - Array.from(suffix).length);
  return Array.from(value.slice(0, caret)).slice(0, available).join('') + suffix;
}

export function inputText(input: HTMLInputElement | HTMLTextAreaElement, limit: number) {
  return limitText(input.value, limit, input.selectionStart ?? input.value.length);
}
