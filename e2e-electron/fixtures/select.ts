import { expect, type Locator } from '@playwright/test';

/**
 * Pick an option from a Radix `Select` (the Kafka forms' `OptionSelect`). Its
 * trigger is a combobox button, not a native `<select>`, so `selectOption`
 * does not apply; the listbox renders in a portal on the page.
 */
export async function pickOption(trigger: Locator, optionName: string): Promise<void> {
  await trigger.click();
  await trigger.page().getByRole('option', { name: optionName, exact: true }).click();
  await expect(trigger).toContainText(optionName);
}
