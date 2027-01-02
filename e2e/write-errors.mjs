import assert from "node:assert/strict";

export async function verifyWriteErrors(browser, baseUrl, screenshotPath) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = [];
  let failure = null;
  let failureMode = "http";
  const attempts = [];
  try {
    await context.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== baseUrl) {
        if (req.resourceType() === "script") {
          return route.fulfill({ status: 200, contentType: "application/javascript", body: "" });
        }
        return route.abort();
      }
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method()) && failure && failure.test(url.pathname)) {
        attempts.push({ method: req.method(), path: url.pathname, body: req.postData() });
        if (failureMode === "network") return route.abort("internetdisconnected");
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: "Simulated write failure" }),
        });
      }
      return route.continue();
    });
    await context.addInitScript(() => {
      window.addEventListener("unhandledrejection", (event) => {
        console.error("Unhandled rejection: " + String(event.reason));
      });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && message.text().startsWith("Unhandled rejection:")) {
        errors.push(message.text());
      }
    });

    async function check(name, pattern, trigger, { mode = "http", beforeRetry } = {}) {
      failure = pattern;
      failureMode = mode;
      attempts.length = 0;
      await trigger();
      const alert = page.getByRole("alert").filter({ hasText: "Your previously saved data is safe." });
      await alert.waitFor({ state: "visible" });
      const retry = alert.getByRole("button", { name: /^(Retry|Try Again)$/ });
      await retry.waitFor({ state: "visible" });
      const box = await alert.boundingBox();
      const viewport = page.viewportSize();
      assert(box && viewport && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height,
        name + " error should be within the current viewport");
      assert.equal(attempts.length, 1, name + " should send one initial write");
      const first = attempts[0];
      if (beforeRetry) await beforeRetry();

      // A second failure must remain visible and retryable.
      await Promise.all([
        page.waitForEvent(mode === "network" ? "requestfailed" : "response", {
          predicate: (item) => {
            const req = mode === "network" ? item : item.request();
            return pattern.test(new URL(req.url()).pathname) && req.method() !== "GET";
          },
        }),
        retry.click(),
      ]);
      await page.waitForFunction(() => {
        const buttons = [...document.querySelectorAll('[role="alert"] button')];
        return buttons.some((b) => /^(Retry|Try Again)$/.test(b.textContent.trim()) && !b.disabled);
      });
      assert.equal(attempts.length, 2, name + " should retry the failed write");

      failure = null;
      await Promise.all([
        page.waitForResponse((res) => pattern.test(new URL(res.url()).pathname) && res.request().method() !== "GET"),
        retry.click(),
      ]);
      await alert.waitFor({ state: "hidden" });
      await page.waitForLoadState("networkidle");
      console.log("  [OK] " + name + ": error, safe-data message, failed retry, successful retry");
    }

    await page.goto(baseUrl + "/", { waitUntil: "networkidle" });
    await check("sign-in", /^\/api\/auth\/demo$/, () => page.getByTestId("sign-in-pi-btn").click());

    await page.getByTestId("new-job-toggle-btn").click();
    await page.getByTestId("job-title-input").fill("Write retry regression");
    await check("create-job", /^\/api\/jobs$/, () => page.getByTestId("create-job-submit").click(), {
      mode: "network",
      beforeRetry: async () => assert.equal(await page.getByTestId("job-title-input").inputValue(), "Write retry regression"),
    });

    await page.getByTestId("quote-contractor-input").fill("Retry Plumbing");
    await page.getByTestId("quote-raw-input").fill("Replace water heater. Labor 200. Materials 300.");
    await check("save-quote", /\/quotes$/, () => page.getByTestId("save-quote-btn").click(), {
      beforeRetry: async () => {
        assert.equal(await page.getByTestId("quote-contractor-input").inputValue(), "Retry Plumbing");
        if (screenshotPath) await page.screenshot({ path: screenshotPath, fullPage: false });
      },
    });
    await page.getByTestId("quote-comparison-matrix").waitFor({ state: "visible" });
    assert.equal(await page.getByTestId("add-quote-form").count(), 0);

    await page.getByTestId("tab-scope").click();
    await check("credentials", /\/quotes\/[^/]+$/, () => page.getByRole("button", { name: "Save Verification Details" }).click());
    await check("save-scope", /\/scope$/, () => page.getByTestId("save-scope-version-btn").click());
    await check("sign-scope", /\/scope\/sign$/, () => page.getByTestId("owner-sign-scope-btn").click());

    await page.getByTestId("tab-shield").click();
    await check("contractor-link", /\/contractor-link$/, () => page.getByTestId("create-contractor-link-btn").click(), {
      mode: "network",
      beforeRetry: async () => assert.equal(await page.getByTestId("active-contractor-share-box").count(), 0),
    });
    await page.getByTestId("open-contractor-portal-btn").click();
    await page.getByTestId("contractor-co-desc").fill("Replace additional pipe");
    await check("contractor-change-order", /\/api\/contractor\/.+\/change-orders$/, () => page.getByTestId("contractor-co-submit").click(), {
      beforeRetry: async () => assert.equal(await page.getByTestId("contractor-co-desc").inputValue(), "Replace additional pipe"),
    });
    await check("contractor-sign", /\/api\/contractor\/.+\/sign/, () => page.getByRole("button", { name: /Co-Sign Scope of Work/ }).click());
    await page.getByTestId("contractor-back-btn").click();
    await check("change-order-decision", /\/change-orders\/.+\/decide$/, () => page.getByTestId("approve-co-CO-01").click());

    await page.getByTestId("tab-progress").click();
    await page.getByTestId("progress-photo-caption").fill("Retry progress photo");
    await check("progress-photo", /\/photos$/, () => page.getByTestId("save-progress-photo-btn").click(), {
      beforeRetry: async () => assert.equal(await page.getByTestId("progress-photo-caption").inputValue(), "Retry progress photo"),
    });
    assert.equal(await page.getByTestId("progress-photo-caption").inputValue(), "");
    await page.getByTestId("signoff-punch-0").waitFor({ state: "visible" });
    await check("punch-signoff", /\/punch-list\/.+$/, () => page.getByTestId("signoff-punch-0").click());

    await page.getByTestId("tab-pegpay").click();
    await check("unlock", /^\/api\/pegpay\/unlock$/, async () => {
      await page.getByTestId("unlock-project_shield-btn").click();
      await page.getByTestId("payment-pay-btn").click();
    });
    await check("create-milestone", /\/milestones$/, () => page.getByTestId("create-milestone-btn").click());
    await check("confirm-milestone", /\/milestones\/.+\/confirm$/, () => page.getByTestId("confirm-milestone-btn").first().click());

    await page.getByTestId("tab-xray").click();
    await check("delete-quote", /\/quotes\/[^/]+$/, () => page.getByRole("button", { name: /Remove quote from/ }).first().click());

    // Partial sample creation: let the first sample save, fail the second, then retry only the remainder.
    await page.getByRole("button", { name: "All Jobs" }).click();
    await page.getByTestId("new-job-toggle-btn").click();
    await page.getByTestId("job-title-input").fill("Sample quote retry regression");
    await page.getByTestId("create-job-submit").click();
    await page.getByTestId("load-sample-quotes-btn").waitFor({ state: "visible" });
    let sampleCount = 0;
    const sampleRoute = async (route) => {
      const req = route.request();
      if (req.method() === "POST" && /\/quotes$/.test(new URL(req.url()).pathname)) {
        sampleCount++;
        if (sampleCount === 2) {
          return route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"Simulated write failure"}' });
        }
      }
      return route.fallback();
    };
    await page.route("**/*", sampleRoute);
    await page.getByTestId("load-sample-quotes-btn").click();
    const sampleAlert = page.getByRole("alert").filter({ hasText: "Could not save the sample quotes." });
    await sampleAlert.waitFor({ state: "visible" });
    await sampleAlert.getByRole("button", { name: "Retry", exact: true }).click();
    await sampleAlert.waitFor({ state: "hidden" });
    await page.waitForLoadState("networkidle");
    assert.equal(sampleCount, 3, "Only the failed sample quote should be retried");
    assert.equal(await page.getByRole("button", { name: /Remove quote from/ }).count(), 2);
    await page.unroute("**/*", sampleRoute);
    console.log("  [OK] sample quotes: retry resumes without duplicating saved quotes");

    const token = await page.evaluate(() => window.localStorage.getItem("scopelock_token"));
    assert(token, "Signed-in session should have a stored token");
    const logoutAuthorization = [];
    page.on("request", (req) => {
      if (new URL(req.url()).pathname === "/api/auth/logout") {
        logoutAuthorization.push(req.headers().authorization ?? null);
      }
    });
    const assertSignedOut = async () => {
      await page.getByTestId("sign-in-pi-btn").waitFor({ state: "visible" });
      assert.equal(await page.getByRole("button", { name: "Sign Out", exact: true }).count(), 0);
      const remaining = await page.evaluate((oldToken) => ({
        token: window.localStorage.getItem("scopelock_token"),
        copies: [...Object.values(window.localStorage), ...Object.values(window.sessionStorage)].filter((v) => v === oldToken).length,
      }), token);
      assert.deepEqual(remaining, { token: null, copies: 0 });
    };

    failure = /^\/api\/auth\/logout$/;
    failureMode = "network";
    await page.getByRole("button", { name: "Sign Out", exact: true }).click();
    const notice = page.getByTestId("logout-notice");
    await notice.waitFor({ state: "visible" });
    await assertSignedOut();
    assert((await notice.innerText()).includes("You're signed out on this device. We couldn't reach the server to end the session everywhere. Retry."));

    failure = null;
    const [retried] = await Promise.all([
      page.waitForResponse((res) => new URL(res.url()).pathname === "/api/auth/logout"),
      notice.getByRole("button", { name: "Retry", exact: true }).click(),
    ]);
    assert.equal(retried.status(), 200);
    await notice.waitFor({ state: "hidden" });
    assert.deepEqual(logoutAuthorization, ["Bearer " + token, "Bearer " + token]);
    await assertSignedOut();

    // A reload must not restore the session from a remaining cookie after a failed logout.
    await page.getByTestId("sign-in-pi-btn").click();
    await page.getByRole("button", { name: "Sign Out", exact: true }).waitFor({ state: "visible" });
    failure = /^\/api\/auth\/logout$/;
    await page.getByRole("button", { name: "Sign Out", exact: true }).click();
    await notice.waitFor({ state: "visible" });
    await page.reload({ waitUntil: "networkidle" });
    await assertSignedOut();
    failure = null;
    console.log("  [OK] sign-out: blocked server logout still signs out locally and clears storage; Retry succeeds after unblocking");

    await page.getByTestId("sign-in-pi-btn").waitFor({ state: "visible" });
    assert.deepEqual(errors, [], "Failed writes must not cause uncaught errors or unhandled rejections");
  } finally {
    await context.close();
  }
}
