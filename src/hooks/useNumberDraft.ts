import { useState } from 'react';

/** A `toSaved` for whole numbers kept between `min` and `max`. */
export function wholeNumber(min: number, max = Number.MAX_SAFE_INTEGER) {
  return (typed: number) => Math.min(max, Math.max(min, Math.trunc(typed)));
}

/**
 * Props for a number input that keeps what is being typed. Replacing an unusable
 * value at once (an empty field or the "0" of "0.5" became 1) made some numbers
 * impossible to type; here the saved value shows again on blur instead. Emptying
 * the field one digit at a time saves each shorter number on the way (30000 ends
 * at 3), so a field left empty goes back to the value from before the deleting.
 */
export function useNumberDraft(
  value: number,
  onValue: (value: number) => void,
  /** The number to save for a typed one, or undefined to keep waiting. */
  toSaved: (typed: number) => number | undefined
) {
  const [draft, setDraft] = useState<{ text: string; before: number } | null>(null);
  return {
    value: draft?.text ?? value,
    onChange: (event: { target: { value: string } }) => {
      // Typing after the "0" of an unset field means a new number, not "0250".
      const text = event.target.value.replace(/^0+(?=\d)/, '');
      const saved = text === '' ? undefined : toSaved(Number(text));
      const shown = draft?.text ?? String(value);
      const deleting = text.length < shown.length && shown.startsWith(text);
      const before = draft?.before ?? value;
      setDraft({ text, before: deleting ? before : (saved ?? before) });
      if (saved !== undefined) onValue(saved);
    },
    onBlur: () => {
      if (draft?.text === '' && draft.before !== value) onValue(draft.before);
      setDraft(null);
    },
  };
}
