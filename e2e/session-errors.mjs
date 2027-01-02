import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const RAW_SERVER_ERROR = "D1_ERROR RAW_INTERNAL_FAILURE: sqlite3 stack trace";

function blockStorage(kind) {
  for (const area of ["localStorage", "sessionStorage"]) {
    if (kind === "getter") {
      Object.defineProperty(window, area, {
        configurable: true,
        get() {
          throw new DOMException("Storage blocked for test", "SecurityError");
        },
      });
    } else {
      const proto = Object.getPrototypeOf(window[area]);
      for (const method of ["getItem", "setItem", "removeItem"]) {
        Object.defineProperty(proto, method, {
          configurable: true,
          value() {
            throw new DOMException("Storage blocked for test", "SecurityError");
          },
        });
      }
    }
  }
}

async function stubExternal(context) {
  await context.route("https://sdk.minepi.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: "// stub" })
  );
  await context.route("https://pi-gateway-app.pages.dev/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: "// stub" })
  );
}

async function signIn(page) {
  await page.getByTestId("sign-in-pi-btn").click();
  await page.getByRole("button", { name: "Sign Out", exact: true }).waitFor({ state: "visible" });
}

async function assertSignedOut(page, label) {
  await page.getByTestId("sign-in-pi-btn").waitFor({ state: "visible", timeout: 8000 });
  assert.equal(await page.getByRole("button", { name: "Sign Out", exact: true }).count(), 0, label + ": Sign Out must be hidden");
}

async function assertSignedIn(page, label) {
  await page.getByRole("button", { name: "Sign Out", exact: true }).waitFor({ state: "visible", timeout: 8000 });
  assert.equal(await page.getByTestId("sign-in-pi-btn").filter({ visible: true }).count(), 0, label + ": sign-in must be hidden");
}

export async function verifySessionAndReads(browser, baseUrl, shotDir) {
  fs.mkdirSync(shotDir, { recursive: true });
  const shot = (page, name) => page.screenshot({ path: path.join(shotDir, name + ".png"), fullPage: true });

  // ---------- Item 1: multi-tab sign-out and sign-in ----------
  for (const transport of ["broadcast", "storage-event"]) {
    for (const logoutMode of ["success", "network"]) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      try {
        await stubExternal(context);
        if (transport === "storage-event") {
          await context.addInitScript(() => {
            Object.defineProperty(window, "BroadcastChannel", { configurable: true, value: undefined });
          });
        }
        let blockLogout = false;
        await context.route("**/api/auth/logout", (route) => (blockLogout ? route.abort("internetdisconnected") : route.continue()));
        const tabA = await context.newPage();
        const tabB = await context.newPage();
        for (const p of [tabA, tabB]) {
          p.setDefaultTimeout(10000);
          await p.goto(baseUrl + "/", { waitUntil: "networkidle" });
        }
        await signIn(tabA);
        await tabB.bringToFront();
        await assertSignedIn(tabB, transport + " tab B before sign-out");
        await tabB.getByTestId("new-job-toggle-btn").click();
        await tabB.getByTestId("job-title-input").fill("Two-tab sign-out job");
        await tabB.getByTestId("create-job-submit").click();
        await tabB.getByTestId("tab-xray").waitFor({ state: "visible" });

        blockLogout = logoutMode === "network";
        await tabA.bringToFront();
        await tabA.getByRole("button", { name: "Sign Out", exact: true }).click();
        await assertSignedOut(tabA, "tab A");
        await tabB.bringToFront();
        await assertSignedOut(tabB, transport + "/" + logoutMode + " tab B after sign-out in tab A");
        assert.equal(await tabB.getByTestId("tab-xray").filter({ visible: true }).count(), 0, "tab B must clear the open job");
        assert.equal(await tabB.getByText("Two-tab sign-out job").count(), 0, "tab B must clear job data");
        await shot(tabB, "two-tab-" + transport + "-" + logoutMode + "-tab-b-signed-out");

        // Signing in again in tab A brings tab B back to the signed-in account.
        blockLogout = false;
        await tabA.bringToFront();
        await signIn(tabA);
        await tabB.bringToFront();
        await assertSignedIn(tabB, transport + " tab B after sign-in in tab A");
        await tabB.getByRole("button", { name: "Sign Out", exact: true }).click();
        await assertSignedOut(tabB, "tab B sign-out");
        await tabA.bringToFront();
        await assertSignedOut(tabA, transport + " tab A after sign-out in tab B");
        console.log("  [OK] multi-tab (" + transport + ", logout " + logoutMode + "): other tab follows sign-out and sign-in, job data cleared");
      } finally {
        await context.close();
      }
    }
  }

  // Focus recheck when no cross-tab message arrives.
  {
    const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
    try {
      await stubExternal(context);
      await context.addInitScript(() => {
        Object.defineProperty(window, "BroadcastChannel", { configurable: true, value: undefined });
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key === "scopelock_session_event") return;
          return setItem.call(this, key, value);
        };
      });
      const tabA = await context.newPage();
      const tabB = await context.newPage();
      for (const p of [tabA, tabB]) {
        p.setDefaultTimeout(10000);
        await p.goto(baseUrl + "/", { waitUntil: "networkidle" });
      }
      await signIn(tabA);
      // Tab B loads after the sign-in, so it starts from the shared session cookie.
      await tabB.reload({ waitUntil: "networkidle" });
      await tabB.bringToFront();
      await assertSignedIn(tabB, "focus test tab B");
      await tabA.bringToFront();
      await tabA.getByRole("button", { name: "Sign Out", exact: true }).click();
      await assertSignedOut(tabA, "focus test tab A");
      await tabB.waitForTimeout(500);
      assert.equal(await tabB.getByRole("button", { name: "Sign Out", exact: true }).count(), 1, "without messages tab B stays as it was until focus");
      await tabB.bringToFront();
      await tabB.evaluate(() => window.dispatchEvent(new Event("focus")));
      await assertSignedOut(tabB, "tab B after focus recheck");
      await shot(tabB, "focus-recheck-tab-b-signed-out");
      console.log("  [OK] focus recheck: tab B signs out on focus when no cross-tab message was delivered");
    } finally {
      await context.close();
    }
  }

  // ---------- Item 2: blocked storage, failed server sign-out, reload ----------
  for (const kind of ["getter", "methods"]) {
    for (const mode of ["http", "network"]) {
      const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
      try {
        await stubExternal(context);
        await context.addInitScript(blockStorage, kind);
        await context.route("**/api/auth/logout", (route) =>
          mode === "http"
            ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Simulated logout failure" }) })
            : route.abort("internetdisconnected")
        );
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        await page.goto(baseUrl + "/", { waitUntil: "networkidle" });
        await signIn(page);
        const cookiesBefore = await context.cookies(baseUrl);
        assert(cookiesBefore.some((c) => c.name === "scopelock_session" && c.value), "sign-in should set the session cookie");
        await page.getByRole("button", { name: "Sign Out", exact: true }).click();
        await page.getByTestId("logout-notice").waitFor({ state: "visible" });
        await assertSignedOut(page, "blocked " + kind);
        await page.reload({ waitUntil: "networkidle" });
        await assertSignedOut(page, "blocked " + kind + " " + mode + " after reload");
        const cookiesAfter = await context.cookies(baseUrl);
        assert(cookiesAfter.some((c) => c.name === "scopelock_signed_out" && c.value === "1"), "signed-out cookie marker should persist");
        await shot(page, "blocked-" + kind + "-" + mode + "-reload-signed-out");

        // Signing in again clears the marker and survives reload.
        await context.unroute("**/api/auth/logout");
        await signIn(page);
        await page.reload({ waitUntil: "networkidle" });
        await assertSignedIn(page, "blocked " + kind + " re-sign-in after reload");
        await page.getByRole("button", { name: "Sign Out", exact: true }).click();
        await assertSignedOut(page, "cleanup sign-out");
        console.log("  [OK] blocked storage (" + kind + ", logout " + mode + "): reload stays signed out; signing in again persists");
      } finally {
        await context.close();
      }
    }
  }

  // Successful server sign-out expires the cookie with matching attributes.
  {
    const context = await browser.newContext();
    try {
      const login = await context.request.post(baseUrl + "/api/auth/demo", { data: {} });
      const setCookie = login.headers()["set-cookie"] || "";
      const logout = await context.request.post(baseUrl + "/api/auth/logout");
      const cleared = logout.headers()["set-cookie"] || "";
      const attrs = (value) => value.split(";").slice(1).map((s) => s.trim().toLowerCase()).filter((s) => !s.startsWith("max-age")).sort();
      assert.deepEqual(attrs(cleared), attrs(setCookie), "logout cookie must repeat the sign-in cookie attributes: " + setCookie + " vs " + cleared);
      assert(/max-age=0/i.test(cleared), "logout cookie must expire immediately");
      assert.equal((await context.cookies(baseUrl)).filter((c) => c.name === "scopelock_session").length, 0, "session cookie must be removed");
      console.log("  [OK] server logout expires scopelock_session with matching attributes (" + cleared + ")");
    } finally {
      await context.close();
    }
  }

  // ---------- Item 9: repeated failed retries keep Retry ----------
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      await stubExternal(context);
      const authorizations = [];
      let failing = true;
      await context.route("**/api/auth/logout", (route) => {
        authorizations.push(route.request().headers().authorization ?? null);
        return failing ? route.abort("internetdisconnected") : route.continue();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      await page.goto(baseUrl + "/", { waitUntil: "networkidle" });
      await signIn(page);
      await page.getByRole("button", { name: "Sign Out", exact: true }).click();
      const notice = page.getByTestId("logout-notice");
      await notice.waitFor({ state: "visible" });
      for (let i = 1; i <= 3; i++) {
        const retry = notice.getByRole("button", { name: "Retry", exact: true });
        await retry.waitFor({ state: "visible" });
        await retry.click();
        await page.waitForTimeout(400);
        await retry.waitFor({ state: "visible" });
        await assertSignedOut(page, "retry " + i);
      }
      await shot(page, "logout-retry-still-available-after-failures");
      failing = false;
      await notice.getByRole("button", { name: "Retry", exact: true }).click();
      await notice.waitFor({ state: "hidden" });
      assert.equal(authorizations.length, 5);
      assert(authorizations[0] && authorizations.every((a) => a === authorizations[0]), "every retry must send the original session token: " + JSON.stringify(authorizations.map(Boolean)));
      const stored = await page.evaluate(() => [...Object.values(localStorage), ...Object.values(sessionStorage), document.cookie]);
      assert(!stored.some((v) => String(v).includes(authorizations[0].replace("Bearer ", ""))), "retry token must never be written to storage");
      console.log("  [OK] sign-out retry: Retry stays after repeated failures and succeeds with the in-memory token");
    } finally {
      await context.close();
    }
  }

  // ---------- Item 3: failed reads ----------
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      await stubExternal(context);
      let readFailure = null;
      let delayReads = false;
      await context.route("**/api/**", async (route) => {
        const url = new URL(route.request().url());
        if (route.request().method() === "GET" && readFailure && readFailure.test(url.pathname)) {
          if (delayReads) await new Promise((r) => setTimeout(r, 1500));
          if (readFailure.mode === "network") return route.abort("internetdisconnected");
          return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: RAW_SERVER_ERROR }) });
        }
        return route.continue();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      await page.goto(baseUrl + "/", { waitUntil: "networkidle" });
      await signIn(page);
      await page.getByTestId("new-job-toggle-btn").click();
      await page.getByTestId("job-title-input").fill("Read error job");
      await page.getByTestId("create-job-submit").click();
      await page.getByTestId("tab-xray").waitFor({ state: "visible" });
      const jobUrl = page.url();

      const checkError = async (label, friendly) => {
        const alert = page.getByRole("alert").filter({ hasText: friendly });
        await alert.waitFor({ state: "visible" });
        const text = await alert.innerText();
        assert(text.includes("Your previously saved data is safe."), label + " must reassure data is safe");
        assert(!text.includes("RAW_INTERNAL_FAILURE") && !text.includes("Failed to fetch") && !text.includes("D1_ERROR"), label + " leaked raw error: " + text);
        await alert.getByRole("button", { name: "Retry", exact: true }).waitFor({ state: "visible" });
        return alert;
      };

      for (const mode of ["http", "network"]) {
        // Job list
        await page.getByRole("button", { name: "All Jobs", exact: true }).click();
        readFailure = Object.assign(/^\/api\/jobs$/, { mode });
        delayReads = true;
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.getByRole("status", { name: "Loading" }).first().waitFor({ state: "visible" });
        assert.equal(await page.getByText("No repair jobs yet").count(), 0, "empty state hidden while loading");
        delayReads = false;
        const jobsAlert = await checkError("jobs " + mode, "Could not load your jobs.");
        assert.equal(await page.getByText("No repair jobs yet").count(), 0, "empty state hidden while jobs error shows");
        await shot(page, "read-error-jobs-" + mode);
        readFailure = null;
        await jobsAlert.getByRole("button", { name: "Retry", exact: true }).click();
        await page.getByText("Read error job").first().waitFor({ state: "visible" });

        // Open job bundle
        readFailure = Object.assign(/^\/api\/jobs\/[a-zA-Z0-9_]+$/, { mode });
        await page.getByText("Read error job").first().click();
        const bundleAlert = await checkError("bundle " + mode, "Could not load this job.");
        assert.equal(await page.getByTestId("tab-xray").filter({ visible: true }).count(), 0, "job content hidden while bundle error shows");
        await shot(page, "read-error-bundle-" + mode);
        readFailure = null;
        await bundleAlert.getByRole("button", { name: "Retry", exact: true }).click();
        await page.getByTestId("tab-xray").waitFor({ state: "visible" });
        console.log("  [OK] failed reads (" + mode + "): jobs and bundle show friendly copy, Retry recovers, no empty state during error");
      }
      void jobUrl;

      // Contractor portal
      await page.getByTestId("tab-shield").click();
      await page.getByTestId("create-contractor-link-btn").click();
      await page.getByTestId("open-contractor-portal-btn").waitFor({ state: "visible" });
      await page.getByTestId("open-contractor-portal-btn").click();
      await page.getByTestId("contractor-co-form").waitFor({ state: "visible" });
      const portalPath = new URL(page.url()).pathname;
      for (const mode of ["http", "network"]) {
        readFailure = Object.assign(/^\/api\/contractor\//, { mode });
        await page.goto(baseUrl + portalPath, { waitUntil: "networkidle" });
        const portalAlert = await checkError("contractor " + mode, "Could not load the contractor portal.");
        assert.equal(await page.getByTestId("contractor-co-form").count(), 0, "portal content hidden while error shows");
        await shot(page, "read-error-contractor-" + mode);
        readFailure = null;
        await portalAlert.getByRole("button", { name: "Retry", exact: true }).click();
        await page.getByTestId("contractor-co-form").waitFor({ state: "visible" });
        console.log("  [OK] failed contractor read (" + mode + "): friendly copy, Retry recovers");
      }
    } finally {
      await context.close();
    }
  }
}
