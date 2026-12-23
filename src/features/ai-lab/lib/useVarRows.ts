import { useState } from 'react';

type VarRow = [name: string, value: string];
type Vars = Record<string, string>;

/**
 * A case's variables as ordered rows. An object holds one value per name and sorts
 * number-like names first, so while typing it would merge or move the rows; they are
 * kept here instead, until the variables change from outside.
 */
export function useVarRows(
  vars: Vars,
  onChange: (vars: Vars) => void
): [VarRow[], (rows: VarRow[]) => void] {
  const [state, setState] = useState({ vars, rows: Object.entries(vars) });
  const rows = state.vars === vars ? state.rows : Object.entries(vars);
  const setRows = (next: VarRow[]) => {
    const nextVars = Object.fromEntries(next);
    setState({ vars: nextVars, rows: next });
    onChange(nextVars);
  };
  return [rows, setRows];
}
