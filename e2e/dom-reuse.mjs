import assert from "node:assert/strict";
import path from "node:path";

export async function verifyDomReuse(browser, baseUrl, screenshotDir) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
  try {
    await context.route("https://sdk.minepi.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "application/javascript", body: "// local stub" })
    );
    await context.route("https://pi-gateway-app.pages.dev/**", (route) =>
      route.fulfill({ status: 200, contentType: "application/javascript", body: "// local stub" })
    );
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));

    const login = await context.request.post(baseUrl + "/api/auth/demo", {
      data: { username: "pagination_user" },
    });
    assert.equal(login.status(), 200);
    const { sessionToken } = await login.json();
    for (let i = 1; i <= 10; i++) {
      const res = await context.request.post(baseUrl + "/api/jobs", {
        headers: { Authorization: "Bearer " + sessionToken },
        data: { title: "Pagination job " + i, domain: "home", category: "plumbing", propertyOrVehicle: "Kitchen" },
      });
      assert.equal(res.status(), 201);
    }
    const all = await (await context.request.get(baseUrl + "/api/jobs", {
      headers: { Authorization: "Bearer " + sessionToken },
    })).json();
    assert.equal(all.jobs.length, 10);

    await page.goto(baseUrl + "/", { waitUntil: "networkidle" });
    const cards = page.locator('button[data-testid^="job-card-"]');
    await cards.first().waitFor({ state: "visible" });
    assert.equal(await cards.count(), 8);
    assert.equal(await page.getByTestId("sign-in-pi-btn").isVisible(), false);
    assert.equal(await page.getByTestId("jobs-prev-page").isDisabled(), true);

    const pager = page.getByTestId("job-list-pagination");
    await pager.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(screenshotDir, "dom-reuse-jobs-375x812.png") });
    for (const id of ["jobs-prev-page", "jobs-next-page"]) {
      const box = await page.getByTestId(id).boundingBox();
      assert(box && box.height >= 44 && box.width >= 44, id + " must be a 44px tap target");
    }
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no horizontal overflow");

    const firstCard = await cards.first().elementHandle();
    const home = await page.getByTestId("sign-in-pi-btn").elementHandle();

    await cards.first().click();
    await page.getByTestId("tab-xray").waitFor({ state: "visible" });
    assert.equal(await page.locator('buttonbutton[data-testid^="job-card-"]:visible').count(), 0);
    await page.getByRole("button", { name: "All Jobs", exact: true }).click();
    await cards.first().waitFor({ state: "visible" });
    assert(await firstCard.evaluate((el) => el.isConnected && el === document.querySelector('button[data-testid^="job-card-"]')), "returning to All Jobs reuses the job list");

    await page.getByTestId("jobs-next-page").click();
    await page.getByText("Showing 9–10 of 10 jobs", { exact: true }).waitFor({ state: "visible" });
    assert.equal(await cards.count(), 2);
    assert.equal(await page.getByTestId("jobs-next-page").isDisabled(), true);
    await page.getByTestId("job-card-" + all.jobs[9].id).click();
    await page.getByTestId("tab-xray").waitFor({ state: "visible" });
    assert.equal(await page.locator("main h1:visible").innerText(), all.jobs[9].title);
    await page.getByRole("button", { name: "All Jobs", exact: true }).click();
    await page.getByText("Showing 9–10 of 10 jobs", { exact: true }).waitFor({ state: "visible" });
    await page.getByTestId("jobs-prev-page").click();
    await page.getByText("Showing 1–8 of 10 jobs", { exact: true }).waitFor({ state: "visible" });

    await cards.first().click();
    await page.getByTestId("tab-xray").waitFor({ state: "visible" });
    const quoteView = await page.getByTestId("toggle-add-quote-btn").elementHandle();
    await page.getByTestId("tab-protect").click();
    await page.getByTestId("tab-xray").click();
    assert(await quoteView.evaluate((el) => el.isConnected), "returning to a job tab reuses its view");

    await page.getByRole("button", { name: "All Jobs", exact: true }).click();
    await page.getByTestId("job-card-" + all.jobs[1].id).click();
    await page.locator("main:visible h1").filter({ hasText: all.jobs[1].title }).waitFor({ state: "visible" });
    assert(await quoteView.evaluate((el) => el.isConnected), "opening another job reuses the quote view");

    const beforeSignOut = await cards.first().elementHandle();
    await page.getByRole("button", { name: "Sign Out", exact: true }).click();
    await page.getByTestId("sign-in-pi-btn").waitFor({ state: "visible" });
    assert.equal(await cards.count(), 0, "signing out removes all private job cards");
    assert(!(await page.locator("body").textContent()).includes("Pagination job "), "signing out removes private job text");
    const signedOutMarkup = await page.locator("body").evaluate((el) => el.outerHTML);
    assert(!signedOutMarkup.includes(all.jobs[1].id), "signing out removes private job identifiers");
    assert.equal(await page.locator('[data-testid="job-detail"]:visible').count(), 0, "signing out hides job details");
    assert(await home.evaluate((el) => el.isConnected && el === document.querySelector('[data-testid="sign-in-pi-btn"]')), "homepage is reused after signing out");
    await page.getByTestId("sign-in-pi-btn").click();
    await cards.first().waitFor({ state: "visible" });
    assert(await quoteView.evaluate((el) => !el.isConnected || Boolean(el.closest('[data-testid="job-detail"][hidden]'))),
      "signing back in does not reopen the previous private job details");
    assert(await beforeSignOut.evaluate((el) => el.isConnected && el === document.querySelector('button[data-testid^="job-card-"]')),
      "signing back in reuses the cleared job card");
    await page.getByRole("button", { name: "Sign Out", exact: true }).click();
    await page.getByTestId("sign-in-pi-btn").waitFor({ state: "visible" });
    assert.equal(await cards.count(), 0);
    assert(!(await page.locator("body").textContent()).includes("Pagination job "));
    assert.deepEqual(errors, []);
    console.log("  [OK] job pagination, reused homepage and job list, private data removed on sign-out");
  } finally {
    await context.close();
  }
}
