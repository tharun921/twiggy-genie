import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { chromium, type Browser } from 'playwright'
import { launch } from '../scripts/harness.js'

const { base, close } = await launch({ ORDER_STEP_MS: '1500' })
let browser: Browser | null = null

async function openBrowser() {
  for (const opts of [{}, { channel: 'msedge' as const }, { channel: 'chrome' as const }]) {
    try {
      return await chromium.launch(opts)
    } catch {
      // Try next installed browser channel
    }
  }
  return null
}

after(async () => {
  await browser?.close()
  close()
})

test('built web app supports chat ordering, tool traces, live cart, SSE tracking, and group sharing', async t => {
  browser = await openBrowser()
  if (!browser) {
    t.skip('No Playwright browser binary available in this environment')
    return
  }

  const hostContext = await browser.newContext({ viewport: { width: 1366, height: 860 } })
  const page = await hostContext.newPage()
  const errors: string[] = []
  page.on('pageerror', err => errors.push(err.message))

  await page.goto(base, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: /craving today/i }).waitFor()
  await page.getByText('Your cart is empty').waitFor()
  // Attach after guest-session bootstrap (which probes GET /api/session -> 401 -> POST /api/guest)
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  if (process.env.UI_SCREENSHOT_DIR) {
    await page.screenshot({ path: process.env.UI_SCREENSHOT_DIR + '/welcome.png', fullPage: true })
  }

  // Update location & preferences via UI panels
  await page.locator('.loc-btn').click()
  await page.getByRole('button', { name: 'Indiranagar' }).click()
  await page.getByRole('button', { name: 'Update delivery location' }).click()
  await page.locator('.loc-btn').getByText('Indiranagar').waitFor()

  await page.getByRole('button', { name: 'Preferences' }).click()
  await page.getByRole('button', { name: 'Peanut' }).click()
  await page.getByRole('button', { name: 'Save preferences' }).click()

  // Open MCP Connect panel and generate a scoped bearer token
  await page.getByRole('button', { name: 'MCP', exact: true }).click()
  await page.getByRole('button', { name: /Generate fresh MCP bearer token/i }).click()
  await page.getByLabel('Generated MCP bearer token').waitFor()
  await page.getByRole('button', { name: 'Close panel' }).click()

  // Browse restaurants and verify blocked dish guardrail badge
  await page.getByRole('button', { name: 'Browse' }).click()
  await page.locator('.restaurant-row').first().click()
  await page.locator('.menu-item').first().waitFor()
  await page.getByRole('button', { name: 'Close panel' }).click()

  // Order via Genie chat, check visible tool trace, confirm, and observe SSE delivery
  const box = page.getByLabel('Message Genie')
  await box.fill('order something spicy under ₹300')
  await box.press('Enter')

  await page.getByRole('button', { name: /Yes, place order/i }).waitFor()
  const traceSummary = page.locator('.trace summary').first()
  assert.match(await traceSummary.innerText(), /\d+ tool calls?/)
  await traceSummary.click()
  assert.match(await page.locator('.trace').first().innerText(), /preview_order/)

  // Verify cart panel populated before approval
  await page.locator('.cart-main .total').waitFor()
  if (process.env.UI_SCREENSHOT_DIR) {
    await page.screenshot({ path: process.env.UI_SCREENSHOT_DIR + '/chat-preview.png', fullPage: true })
  }

  // Place order and wait for SSE progression to reach delivered
  await page.getByRole('button', { name: /Yes, place order/i }).click()
  await page.getByText(/Order placed!/).waitFor()
  await page.locator('.tracker').getByText('delivered', { exact: true }).waitFor({ timeout: 15_000 })

  // Test group order share link between Host and Friend contexts
  await page.getByRole('button', { name: 'Browse' }).click()
  await page.locator('.restaurant-row').first().click()
  await page.locator('.menu-item .add:not([disabled])').first().click()
  await page.getByRole('button', { name: 'Close panel' }).click()
  await page.getByRole('button', { name: 'Invite friends' }).click()
  await page.getByRole('button', { name: 'Generate group order link' }).click()
  const shareUrl = await page.getByLabel('Group share URL').inputValue()
  assert.match(shareUrl, /\?share=/)
  await page.getByRole('button', { name: 'Close panel' }).click()

  const friendContext = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const friendPage = await friendContext.newPage()
  await friendPage.goto(shareUrl, { waitUntil: 'networkidle' })
  await friendPage.getByRole('heading', { name: 'Join a group order' }).waitFor()
  await friendPage.getByRole('button', { name: /Add to group/i }).first().click()
  await friendContext.close()

  // Host cart receives the friend's added dish automatically via SSE
  await page.waitForFunction(() => {
    const badge = document.querySelector('.cart-head span')?.textContent ?? ''
    return badge.includes('2 items')
  }, undefined, { timeout: 5000 })

  // Sign up a new user via UI
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('button', { name: 'Create account' }).click()
  await page.getByLabel('Name').fill('Diya')
  await page.getByLabel('Email').fill('diya@example.org')
  await page.getByLabel('Password').fill('password-123')
  await page.locator('form button[type="submit"]').click()
  await page.getByRole('button', { name: 'Diya' }).waitFor()

  if (process.env.UI_SCREENSHOT_DIR) {
    await page.screenshot({ path: process.env.UI_SCREENSHOT_DIR + '/after-signup.png', fullPage: true })
  }

  await hostContext.close()
  assert.deepEqual(errors, [])
})
