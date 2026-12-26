import { fillFirstMonacoEditor, setUrl, switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/**
 * End-to-end coverage for `{{var}}` highlighting across every HTTP request
 * input on the desktop renderer: the URL bar overlay, the params/headers value
 * overlay, and the Monaco body decorations. Proves the resolved (amber) vs
 * unresolved (red) distinction the Environment Manager promises — a defined
 * variable resolves, an undefined one is flagged before the request fires.
 *
 * One env is created and made active up front; the three surfaces are then
 * exercised in the same window (worker-scoped Electron instance).
 */
test.describe('Desktop variable highlighting', () => {
  test('resolved vs unresolved tokens in URL, params and the Monaco body', async ({
    app: page,
    servers,
  }) => {
    // --- active env with a single `baseUrl` variable -----------------------
    await page.getByRole('button', { name: /Switch environment/ }).click();
    const envDialog = page.getByRole('dialog', { name: 'Environments' });
    // An environment left by an earlier spec turns the button into a menu.
    const manage = page.getByRole('menuitem', { name: 'Manage environments…' });
    await expect(envDialog.or(manage)).toBeVisible();
    if (await manage.isVisible()) await manage.click();
    await envDialog.getByRole('button', { name: 'New environment', exact: true }).click();
    const envName = envDialog.getByRole('textbox', { name: 'Environment name' });
    await envName.fill('Local');
    await envName.press('Enter');
    await envDialog.getByRole('button', { name: 'Add variable' }).click();
    await envDialog.getByPlaceholder('Variable name').last().fill('baseUrl');
    await envDialog.getByPlaceholder('Variable value').last().fill(servers.http.url);
    // The first environment made is active already.
    const setActive = envDialog.getByRole('button', { name: 'Set as active' });
    if (await setActive.isVisible()) await setActive.click();
    await envDialog.getByRole('button', { name: 'Close environments' }).click();
    await expect(envDialog).not.toBeVisible();

    await switchMode(page, 'http');

    // --- 1. URL bar overlay ------------------------------------------------
    await setUrl(page, '{{baseUrl}}/{{missing}}/json');
    await page.keyboard.press('Escape');
    await expect(page.locator('.sp-variable')).toHaveText('{{baseUrl}}');
    await expect(page.locator('.sp-variable-unresolved')).toHaveText('{{missing}}');
    await expect(page.locator('.sp-variable-unresolved')).toHaveAttribute(
      'title',
      /Unresolved variable: missing/
    );

    // --- 2. Params value overlay ------------------------------------------
    // Scope to the rows container — the URL bar overlay above also paints a
    // `.sp-variable` for {{baseUrl}}, so the page-wide locator isn't unique.
    // The app reopens the last used section, so an earlier spec may have left another one open.
    await page
      .getByRole('tab', { name: /^Params/ })
      .filter({ visible: true })
      .first()
      .click();
    const rows = page.getByTestId('param-rows').filter({ visible: true }).first();
    await page.getByLabel('New entry key').filter({ visible: true }).first().fill('q');
    const ghostValue = page.getByLabel('New entry value').filter({ visible: true }).first();
    await ghostValue.fill('{{baseUrl}}-{{missing}}');
    await ghostValue.press('Enter');
    // The committed row input goes transparent; only the overlay paints tokens.
    await expect(page.getByRole('textbox', { name: 'Parameter value, row 1' })).toHaveClass(
      /text-transparent/
    );
    await expect(rows.locator('.sp-variable')).toHaveText('{{baseUrl}}');
    await expect(rows.locator('.sp-variable-unresolved')).toHaveText('{{missing}}');

    // --- 3. Monaco body decorations ---------------------------------------
    await page.getByRole('tab', { name: 'Body', exact: true }).click();
    await page
      .getByRole('radio', { name: 'JSON', exact: true })
      .filter({ visible: true })
      .first()
      .click();
    await fillFirstMonacoEditor(page, '{ "u": "{{baseUrl}}", "m": "{{missing}}" }');

    // Resolved → accent decoration; unresolved → warning decoration. Monaco
    // splits the string token at the decoration boundary, so each decorated
    // span holds exactly the {{token}}.
    await expect(page.locator('.monaco-var-resolved').first()).toHaveText('{{baseUrl}}');
    await expect(page.locator('.monaco-var-unresolved').first()).toHaveText('{{missing}}');
  });
});
