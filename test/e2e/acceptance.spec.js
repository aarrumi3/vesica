// Functional acceptance test from the build spec:
// open the platform, create an investigation, import two documents, extract entities, visualize relationships,
// choose a reasoning method, inspect source-linked conclusions, verify a finding, create a task, export a report.
import { test, expect } from '@playwright/test';
import path from 'node:path';

const fx = (f) => path.resolve('test/fixtures', f);

test('investigation workflow on real supplied evidence', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto('/');
  await page.fill('#au-user', 'investigator');
  await page.fill('#au-pw', 'a-long-password-1');
  await page.click('#authform button[type=submit]');
  await expect(page.locator('.tabs')).toBeVisible();

  // Create an investigation
  await page.click('[data-act=new-case]');
  await page.fill('#f-title', 'Harbor contract review');
  await page.waitForTimeout(900);

  // Import two documents
  await page.setInputFiles('#ev-files', [fx('minutes.txt'), fx('disclosure.txt')]);
  await expect(page.locator('.ev')).toHaveCount(2);
  await expect(page.locator('.ev').first()).toContainText('minutes');

  // Entities were extracted; visualize relationships through the accessible list view
  await page.click('[data-tab=graph]');
  await page.click('[data-act=glist]');
  await expect(page.getByRole('cell', { name: 'director of' }).first()).toBeVisible();
  await page.locator('button[data-act=sel-ent]', { hasText: 'Arin Delacroix' }).click();
  const insp = page.locator('#insp');
  await expect(insp).toContainText('Arin Delacroix');

  // Inspect the source-linked relationship and verify it
  await insp.locator('[data-act=sel-edge]').filter({ hasText: 'source claim' }).first().click();
  await expect(insp.locator('.passage').first()).toContainText('E');
  await insp.locator('select[data-edgest]').selectOption('verified');
  await expect(insp.locator('select[data-edgest]')).toHaveValue('verified');

  // Contradiction detected across the two sources
  await page.click('[data-tab=contradictions]');
  await expect(page.locator('.contra')).toContainText('registered address');

  // Choose reasoning methods
  await page.click('[data-tab=reasoning]');
  await page.click('button.mode[data-m=abductive]');
  await page.click('button.mode[data-m=deductive]');
  await page.fill('textarea[data-bind="reasoning.deductive.premises"]', 'Every company in Registry A must file an annual return.\nMeridian Freight Holdings Ltd is a company in Registry A. [E1]');
  await page.fill('input[data-bind="reasoning.deductive.goal"]', 'Meridian Freight Holdings Ltd must file an annual return');
  await expect(page.locator('#rout .verdict')).toContainText('Valid');

  // Create a task
  await page.click('[data-tab=tasks]');
  await page.fill('#task-new', 'Request the filing history for Meridian');
  await page.click('[data-act=add-task]');
  await expect(page.locator('.task')).toContainText('Request the filing history');

  // Export the report
  await page.click('[data-tab=report]');
  const report = page.locator('article.panel');
  await expect(report).toContainText('Verified findings');
  await expect(report).toContainText('director of Kestrel Advisory LLC');
  await page.click('[data-act=export]');
  await expect(page.locator('#exout')).toHaveValue(/## Evidence inventory/);

  // Everything was saved to the server: reload and check
  await page.waitForTimeout(1200);
  await page.reload();
  await expect(page.locator('#f-title')).toHaveValue('Harbor contract review');
  await page.click('[data-tab=tasks]');
  await expect(page.locator('.task')).toContainText('Request the filing history');

  expect(errors).toEqual([]);
});
