import { switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/** A stream or MCP tab pointed at an ordinary HTTP address says so. */

test('SSE: a JSON answer is named and quoted', async ({ app: page, servers }) => {
  await switchMode(page, 'sse');
  await page.getByPlaceholder('https://echo.restura.dev/sse').fill(`${servers.http.url}/json`);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(
    page
      .getByText(/The server answered 200 with application\/json, not with an event stream/)
      .first()
  ).toBeVisible();
});

test('MCP: an ordinary API is told apart from an MCP server', async ({ app: page, servers }) => {
  await switchMode(page, 'mcp');
  await page.getByRole('textbox', { name: /URL/ }).first().fill(`${servers.http.url}/json`);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(
    page.getByText(/This address answered, but not as an MCP server\. Check the path/).first()
  ).toBeVisible();
  await expect(page.getByText(/invalid_union|probe/)).toHaveCount(0);
});
