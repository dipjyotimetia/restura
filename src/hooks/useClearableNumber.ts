import { useState } from 'react';

/**
 * Props for a whole-number input that never goes below `min` but can be emptied
 * while typing. Putting the minimum back on the empty field would leave the user
 * typing after it: clear "100", type "50", get "150". Blur shows the value again.
 */
export function useClearableNumber(value: number, onValue: (value: number) => void, min = 0) {
  const [cleared, setCleared] = useState(false);
  return {
    value: cleared ? '' : value,
    onChange: (event: { target: { value: string } }) => {
      const text = event.target.value;
      setCleared(text === '');
      onValue(Math.max(min, Math.floor(Number(text)) || 0));
    },
    onBlur: () => setCleared(false),
  };
}
