import { expect, test } from '../fixtures/electronApp';

/**
 * Desktop-only surfaces that the web e2e suite can never verify: protocols
 * gated behind isElectron() must be present in the real desktop build.
 * Kafka/MQTT need live brokers, so this asserts presence, not round-trips.
 */
test.describe('Desktop-only protocol surfaces', () => {
  test('MQTT and Kafka modes are offered in the new-request menu', async ({ app: page }) => {
    await page.getByRole('button', { name: 'Choose request protocol', exact: true }).click();
    // Each menu item embeds a ProtoChip whose label ("MQTT"/"Kafka") prefixes the
    // accessible name. Match on the descriptive label as a substring rather than exact.
    await expect(page.getByRole('menuitem', { name: 'MQTT', exact: true })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Kafka', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
  });
});
