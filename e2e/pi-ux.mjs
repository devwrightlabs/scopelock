import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

async function stubExternal(context) {
  await context.route("https://sdk.minepi.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: "// stub" })
  );
  await context.route("https://pi-gateway-app.pages.dev/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: "// stub" })
  );
}

async function auditScreen(page, name, { sticky = true } = {}) {
  const text = await page.evaluate(() => document.body.innerText);
  assert(!text.includes("$"), name + " must not show a dollar sign");
  assert(!/USD/i.test(text), name + " must not show USD");
  const mains = await page.locator("main").count();
  assert.equal(mains, 1, name + " should have exactly one <main>, got " + mains);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert(overflow <= 0, name + " has horizontal overflow of " + overflow + "px");
  const small = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll("body *")) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (ownText && parseFloat(style.fontSize) < 12) out.push(el.tagName + " " + style.fontSize + " " + el.textContent.trim().slice(0, 30));
    }
    return out;
  });
  assert.equal(small.length, 0, name + " has text under 12px: " + small.join(" | "));
  const targets = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll("button, a[href], select, input:not([type=hidden]), textarea, [role=button]")) {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || style.visibility === "hidden") continue;
      if (r.height < 44 || r.width < 44) out.push((el.getAttribute("data-testid") || el.textContent.trim().slice(0, 30) || el.tagName) + " " + Math.round(r.width) + "x" + Math.round(r.height));
    }
    return out;
  });
  assert.equal(targets.length, 0, name + " has tap targets under 44px: " + targets.join(" | "));
  if (sticky) {
    const bars = page.getByTestId("sticky-cta").filter({ visible: true });
    assert.equal(await bars.count(), 1, name + " should have one sticky CTA bar");
    const primaries = await bars.locator(".btn-primary, .btn-pi").count();
    assert.equal(primaries, 1, name + " sticky bar should hold one primary button");
    const outside = await page.evaluate(() =>
      [...document.querySelectorAll(".btn-primary, .btn-pi")].filter((b) => !b.closest("[hidden]") && !b.closest("[data-testid=sticky-cta]") && !b.closest("[data-testid=payment-confirm-sheet]")).map((b) => b.textContent.trim())
    );
    assert.equal(outside.length, 0, name + " has competing primary buttons: " + outside.join(" | "));
    const box = await bars.locator(".btn-primary, .btn-pi").boundingBox();
    const vp = page.viewportSize();
    assert(box && box.y + box.height <= vp.height + 1 && box.y > vp.height * 0.75, name + " sticky CTA should sit in the bottom thumb zone");
    const centered = Math.abs(box.x + box.width / 2 - vp.width / 2);
    assert(centered <= 2, name + " sticky CTA is not centered, offset " + centered);
  }
}

export async function verifyPiUx(browser, baseUrl, shotDir) {
  fs.mkdirSync(shotDir, { recursive: true });
  for (const viewport of [{ width: 390, height: 844 }, { width: 375, height: 812 }]) {
    const tag = viewport.width + "x" + viewport.height;
    const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true });
    await stubExternal(context);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const shot = (name) => page.screenshot({ path: path.join(shotDir, name + "-" + tag + ".png"), fullPage: false });
    try {
      await page.goto(baseUrl + "/", { waitUntil: "networkidle" });
      await auditScreen(page, "Homepage " + tag);
      assert.equal(await page.getByTestId("sticky-cta").filter({ visible: true }).getByTestId("sign-in-pi-btn").count(), 1, "Homepage sticky CTA is Sign in with Pi");
      assert.equal(await page.getByTestId("sign-in-pi-btn").count(), 1, "Homepage has exactly one Sign in with Pi");
      await shot("01-homepage");

      await page.getByTestId("sign-in-pi-btn").click();
      await page.getByTestId("new-job-toggle-btn").waitFor({ state: "visible" });
      await auditScreen(page, "Job list " + tag);
      await shot("02-job-list");

      await page.getByTestId("new-job-toggle-btn").click();
      await page.getByTestId("job-title-input").fill("Pi UX regression " + tag);
      await auditScreen(page, "Create job " + tag);
      await page.getByTestId("create-job-submit").click();
      await page.getByTestId("load-sample-quotes-btn").waitFor({ state: "visible" });

      // Item 4: quote text area placeholder has no dollar signs.
      const placeholder = await page.getByTestId("quote-raw-input").getAttribute("placeholder");
      assert(placeholder && placeholder.includes("Total: 1,890") && !placeholder.includes("$"), "Quote placeholder should use reference amounts without dollar signs: " + placeholder);

      await page.getByTestId("load-sample-quotes-btn").click();
      await page.getByTestId("quote-comparison-matrix").waitFor({ state: "visible" });
      // The matrix appears after the first sample; audit after both samples finish loading.
      await page.getByText("Side-by-Side Comparison Matrix (2 Bids)", { exact: true }).waitFor({ state: "visible" });
      await page.getByTestId("sticky-go-scope-btn").waitFor({ state: "visible" });
      await auditScreen(page, "Quote X-Ray " + tag);

      // Item 6: quote card shows the Pi total before the contractor name.
      const order = await page.evaluate(() => {
        const price = document.querySelector("[data-testid^=quote-card-price-]");
        if (!price) return null;
        const name = price.parentElement.querySelector(".h3");
        return { price: price.textContent.trim(), before: !!(price.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING) };
      });
      assert(order && /Pi/.test(order.price) && order.before, "Quote card should show the Pi price before the contractor: " + JSON.stringify(order));
      const matrixFirst = await page.evaluate(() => {
        const head = document.querySelector("[data-testid=quote-comparison-matrix] thead, [data-testid=quote-comparison-matrix]");
        return head ? head.textContent : "";
      });
      assert(!matrixFirst.includes("$"), "Comparison matrix should not show $");
      await page.waitForFunction(() => ![...document.querySelectorAll("[data-testid=sticky-cta] button:disabled")].some((b) => !b.closest("[hidden]")));
      await page.getByTestId("quote-comparison-matrix").scrollIntoViewIfNeeded();
      await shot("03-quote-xray");

      // Item 6: job card shows the Pi price first.
      await page.getByRole("button", { name: "All Jobs" }).click();
      const card = page.locator("button[data-testid^=job-card-]").filter({ hasText: "Pi UX regression " + tag }).first();
      await card.waitFor({ state: "visible" });
      const jobPrice = await card.evaluate((el) => {
        const price = el.querySelector(".job-card-price");
        const title = el.querySelector(".h2");
        return price && title ? { text: price.textContent.trim(), first: el.firstElementChild === price || price.contains(el.firstElementChild) || !!(price.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING) } : null;
      });
      assert(jobPrice && /^\d[\d,]*\.\d{2} Pi/.test(jobPrice.text) && jobPrice.first, "Job card should lead with its Pi price: " + JSON.stringify(jobPrice));
      await auditScreen(page, "Job list with jobs " + tag);
      await shot("04-job-list-prices");
      await card.click();
      await page.getByTestId("tab-xray").waitFor({ state: "visible" });

      // Item 4: allowance inputs keep reference amounts and show a Pi estimate at the live rate.
      await page.getByTestId("tab-scope").click();
      const scopeText = await page.evaluate(() => document.body.innerText);
      assert(!/USD reference/i.test(scopeText), "Scope should not say USD reference");
      assert.equal((await page.locator("label[for=all-cap]").innerText()).trim(), "Allowance Cap (reference amount)");
      await page.locator("#all-cap").fill("100");
      const allowanceField = await page.locator("#all-cap").locator("xpath=..").innerText();
      assert(/Pi estimate at the live rate: .* Pi/.test(allowanceField), "Allowance should show its Pi estimate at the live rate: " + allowanceField);
      await auditScreen(page, "Scope " + tag);
      await shot("05-scope");

      await page.getByTestId("tab-shield").click();
      await auditScreen(page, "Change orders " + tag);
      await shot("06-change-orders");

      // Item 10: Photos & Punch empty state with one CTA.
      await page.getByTestId("tab-progress").click();
      const photosEmpty = page.getByTestId("photos-empty-state");
      await photosEmpty.waitFor({ state: "visible" });
      assert.equal(await photosEmpty.locator("button, a").count(), 1, "Photos empty state has exactly one CTA");
      await photosEmpty.getByTestId("photos-empty-cta").click();
      assert(await page.locator("#photo-cap").evaluate((el) => el === document.activeElement), "Photos empty CTA focuses the caption");
      await auditScreen(page, "Progress " + tag);
      await shot("07-progress-empty");

      // Item 5: unlock asks for confirmation first.
      await page.getByTestId("tab-pegpay").click();
      const milestonesEmpty = page.getByTestId("milestones-empty-state");
      await milestonesEmpty.waitFor({ state: "visible" });
      assert.equal(await milestonesEmpty.locator("button, a").count(), 1, "Milestones empty state has exactly one CTA");
      assert.equal((await page.locator("label[for=ms-amt]").innerText()).trim(), "Agreed Value (reference amount)");
      await auditScreen(page, "PegPay " + tag);
      await shot("08-pegpay-empty");

      let unlockRequests = 0;
      page.on("request", (req) => {
        if (req.method() === "POST" && new URL(req.url()).pathname === "/api/pegpay/unlock") unlockRequests++;
      });
      await page.getByTestId("sticky-unlock-btn").click();
      const sheet = page.getByTestId("payment-confirm-sheet");
      await sheet.waitFor({ state: "visible" });
      await page.waitForTimeout(300);
      assert.equal(unlockRequests, 0, "Opening the confirmation sheet must not start a payment");
      const sheetText = await sheet.innerText();
      assert(/Fee\s*\n?\s*0\.00 Pi/.test(sheetText), "Sheet shows the 0 fee: " + sheetText);
      assert(/Total/.test(sheetText), "Sheet shows the total");
      assert(sheetText.includes("Pi Wallet"), "Sheet explains payment goes through Pi Wallet");
      assert(!sheetText.includes("$"), "Sheet has no dollar sign");
      const total = (await page.getByTestId("payment-total").innerText()).trim();
      const pay = (await page.getByTestId("payment-pay-btn").innerText()).trim();
      assert.equal(pay, "Pay " + total, "Pay button names the exact total");
      const cancel = page.getByTestId("payment-cancel-btn");
      assert(await cancel.evaluate((el) => el.classList.contains("btn-quiet")), "Cancel is a quiet text button");
      const payBox = await page.getByTestId("payment-pay-btn").boundingBox();
      const cancelBox = await cancel.boundingBox();
      assert(cancelBox.y < payBox.y, "Cancel sits above the pay button");
      assert(payBox.y > viewport.height * 0.6, "Pay button is in the bottom thumb zone");
      assert.equal(await page.getByTestId("sticky-cta").filter({ visible: true }).count(), 0, "Sticky CTA hides while the sheet is open");
      await shot("09-payment-sheet");
      await cancel.click();
      await sheet.waitFor({ state: "hidden" });
      assert.equal(unlockRequests, 0, "Cancel must not start a payment");

      await page.getByTestId("sticky-unlock-btn").click();
      await sheet.waitFor({ state: "visible" });
      await page.getByTestId("payment-pay-btn").click();
      await sheet.waitFor({ state: "hidden" });
      await page.waitForTimeout(500);
      assert.equal(unlockRequests, 1, "Confirming the sheet sends exactly one unlock");
      await auditScreen(page, "PegPay unlocked " + tag);
      await shot("10-pegpay-unlocked");

      await page.getByTestId("tab-protect").click();
      await auditScreen(page, "Warranty " + tag);
      await shot("11-warranty");
      console.log("  [OK] Pi UX " + tag + ": reference amount labels, payment sheet, price order, one sticky CTA, empty states, one main, tap targets, text size, no overflow");
    } finally {
      await context.close();
    }
  }
}
