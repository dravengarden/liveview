/**
 * Scripts written without spaces between words, and their full-width
 * punctuation. Hangul is left out: Korean separates words with spaces.
 */
const CJK =
  /^[\u2E80-\u2FDF\u3000-\u30FF\u3100-\u312F\u3190-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFF}]$/u;

/** Whether one character belongs to a script without spaces. */
export const isCjk = (character: string): boolean => CJK.test(character);
