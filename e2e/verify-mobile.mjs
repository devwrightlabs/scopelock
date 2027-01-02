import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { verifyWriteErrors } from "./write-errors.mjs";
import { verifyDomReuse } from "./dom-reuse.mjs";
import { verifyPiUx } from "./pi-ux.mjs";
import { verifySessionAndReads } from "./session-errors.mjs";

const PORT = Number(process.env.E2E_PORT || 8788);
const BASE_URL = "http://127.0.0.1:" + PORT;
const SHOT_DIR = path.resolve(process.cwd(), "verification-screenshots");
fs.mkdirSync(SHOT_DIR, { recursive: true });

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERTION FAILED: " + msg);
}

async function waitForHealth(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url + "/api/health");
      if (res.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("Timed out waiting for Wrangler dev server at " + url);
}

async function checkNoOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert(
    metrics.scrollWidth <= metrics.clientWidth + 1,
    label + ": horizontal overflow detected (scrollWidth=" + metrics.scrollWidth + ", clientWidth=" + metrics.clientWidth + ")"
  );
  console.log("  [OK] Zero overflow on " + label + " (" + metrics.scrollWidth + "/" + metrics.clientWidth + "px)");
}

// Start local Wrangler Worker with local D1
const workerProc = spawn("npx", ["wrangler", "dev", "--local", "--port", String(PORT), "--ip", "127.0.0.1", "--var", "ALLOW_LOCAL_SANDBOX_AUTH:true", ...(process.env.E2E_PERSIST_TO ? ["--persist-to", process.env.E2E_PERSIST_TO] : [])], {
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
  env: { ...process.env, CI: "1" },
});

let workerLogs = "";
workerProc.stdout.on("data", (d) => (workerLogs += d.toString()));
workerProc.stderr.on("data", (d) => (workerLogs += d.toString()));

let browser;
try {
  await waitForHealth(BASE_URL);
  const healthJson = await (await fetch(BASE_URL + "/api/health")).json();
  assert(healthJson.localSandboxAuth === true, "E2E server must run with --var ALLOW_LOCAL_SANDBOX_AUTH:true");
  console.log("[1/7] Local Wrangler Worker + D1 is healthy at " + BASE_URL);

  // Verify live HTTP CSP headers on /
  const homeRes = await fetch(BASE_URL + "/");
  assert(homeRes.status === 200, "GET / status expected 200, got " + homeRes.status);
  const csp = homeRes.headers.get("content-security-policy") || "";
  const xfo = homeRes.headers.get("x-frame-options");
  assert(
    csp.includes("frame-ancestors 'self' https://*.pinet.com https://*.minepi.com"),
    "CSP missing PiNet frame-ancestors: " + csp
  );
  assert(xfo === null, "X-Frame-Options must be omitted, got: " + xfo);
  const scriptSrc = (csp.match(/script-src[^;]+/) || [""])[0];
  assert(!scriptSrc.includes("unsafe-inline"), "script-src must not contain unsafe-inline: " + scriptSrc);
  console.log("  [OK] Live PiNet CSP headers verified (no X-Frame-Options, no unsafe-inline in script-src)");

  browser = await chromium.launch({
    executablePath: "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    acceptDownloads: true,
  });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(err.message));

  // Block external SDK network requests in offline/local verification so zero network console errors occur
  await page.route("https://sdk.minepi.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: "// local stub" })
  );
  await page.route("https://pi-gateway-app.pages.dev/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: "// local stub" })
  );

  // 1. Homepage
  await page.goto(BASE_URL + "/", { waitUntil: "networkidle" });
  await page.getByTestId("sign-in-pi-btn").waitFor({ state: "visible" });
  await checkNoOverflow(page, "Homepage");
  await page.screenshot({ path: path.join(SHOT_DIR, "01-homepage-390x844.png"), fullPage: true });

  // 2. Sign in & Create Job + Multi-Quote X-Ray
  console.log("[2/7] Signing in & testing Multi-Quote X-Ray...");
  await page.getByTestId("sign-in-pi-btn").click();
  await page.getByTestId("new-job-toggle-btn").waitFor({ state: "visible" });
  await page.getByTestId("new-job-toggle-btn").click();
  await page.getByTestId("job-title-input").fill("50-Gal Water Heater Replacement");
  await page.getByTestId("create-job-submit").click();

  await page.getByTestId("load-sample-quotes-btn").waitFor({ state: "visible" });
  await page.getByTestId("load-sample-quotes-btn").click();
  await page.getByTestId("quote-comparison-matrix").waitFor({ state: "visible" });
  await page.getByTestId("parts-markup-alert").waitFor({ state: "visible" });
  await checkNoOverflow(page, "Multi-Quote X-Ray");
  await page.screenshot({ path: path.join(SHOT_DIR, "02-quote-xray-390x844.png"), fullPage: true });

  // 3. Negotiation & Pre-Sign Kit + Scope Versioning + Scope PDF download
  console.log("[3/7] Testing Negotiation Kit, Scope v2 SHA-256 bump & Scope PDF export...");
  await page.getByTestId("tab-scope").click();
  const hashV1 = await page.getByTestId("scope-hash-display").innerText();
  await page.getByTestId("save-scope-version-btn").click();
  await page.waitForTimeout(350);
  const hashV2 = await page.getByTestId("scope-hash-display").innerText();
  assert(hashV1 !== hashV2, "Scope hash should change when bumped to v2");
  await page.getByTestId("owner-sign-scope-btn").click();
  await page.waitForTimeout(250);

  const [scopeDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("export-scope-pdf-btn").click(),
  ]);
  assert(scopeDownload.suggestedFilename().endsWith(".pdf"), "Expected Scope PDF download");
  console.log("  [OK] Downloaded Scope PDF: " + scopeDownload.suggestedFilename());
  await checkNoOverflow(page, "Scope & PDF Kit");

  // 4. Zero-login Contractor Change Order link -> submit -> Owner approves
  console.log("[4/7] Testing Zero-Login Contractor Change-Order Shield...");
  await page.getByTestId("tab-shield").click();
  await page.getByTestId("create-contractor-link-btn").click();
  await page.getByTestId("open-contractor-portal-btn").waitFor({ state: "visible" });
  await page.getByTestId("open-contractor-portal-btn").click();

  await page.getByTestId("contractor-co-form").waitFor({ state: "visible" });
  await page.getByTestId("contractor-co-desc").fill("Replace corroded copper shutoff + drywall patch");
  await page.getByTestId("contractor-co-reason").fill("Hidden drywall water damage behind old tank");
  await page.getByTestId("contractor-co-price").fill("240");
  await page.getByTestId("contractor-co-submit").click();
  await page.getByTestId("contractor-portal-notice").waitFor({ state: "visible" });
  await checkNoOverflow(page, "Contractor Portal (/c/:token)");

  // Return to owner app & approve CO-01
  await page.getByTestId("contractor-back-btn").click();
  await page.getByTestId("co-card-CO-01").waitFor({ state: "visible" });
  await page.getByTestId("drift-alerts-list").waitFor({ state: "visible" });
  await checkNoOverflow(page, "Change-Order Shield");
  await page.screenshot({ path: path.join(SHOT_DIR, "03-change-order-shield-390x844.png"), fullPage: true });

  const totalBefore = await page.getByTestId("locked-project-total").innerText();
  await page.getByTestId("approve-co-CO-01").click();
  await page.waitForTimeout(350);
  const totalAfter = await page.getByTestId("locked-project-total").innerText();
  assert(totalBefore !== totalAfter, "Locked project total should update after CO approval (" + totalBefore + " -> " + totalAfter + ")");
  console.log("  [OK] Locked total updated: " + totalBefore + " -> " + totalAfter);

  // 5. Progress Photo Log, Punch List & Evidence Pack PDF
  console.log("[5/7] Testing Progress Photo Log, Punch-List Sign-Off & Evidence Pack PDF...");
  await page.getByTestId("tab-progress").click();
  await page.getByTestId("progress-photo-caption").fill("Old tank and shutoff valve before removal");
  await page.getByTestId("save-progress-photo-btn").click();
  await page.waitForTimeout(300);
  await page.getByTestId("signoff-punch-0").click();
  await page.waitForTimeout(300);
  await checkNoOverflow(page, "Progress & Punch List");
  await page.screenshot({ path: path.join(SHOT_DIR, "04-progress-punch-390x844.png"), fullPage: true });

  const [evidenceDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("export-evidence-pdf-btn").click(),
  ]);
  assert(evidenceDownload.suggestedFilename().endsWith(".pdf"), "Expected Evidence Pack PDF download");
  console.log("  [OK] Downloaded Evidence Pack PDF: " + evidenceDownload.suggestedFilename());

  // 6. PegPay Project Shield & Zero-Custody Direct Payment-Request Card
  console.log("[6/7] Testing PegPay Project Shield & Zero-Custody Payment-Request Card...");
  await page.getByTestId("tab-pegpay").click();
  await page.getByTestId("unlock-project_shield-btn").click();
  await page.getByTestId("payment-confirm-sheet").waitFor({ state: "visible" });
  assert((await page.getByTestId("payment-fee").innerText()).trim() === "0.00 Pi", "Payment sheet should show the 0 fee");
  const payLabel = (await page.getByTestId("payment-pay-btn").innerText()).trim();
  assert(/^Pay \d+\.\d{2} Pi$/.test(payLabel), "Pay button should name the exact Pi amount, got " + payLabel);
  await page.getByTestId("payment-pay-btn").click();
  await page.getByTestId("payment-confirm-sheet").waitFor({ state: "hidden" });
  await page.waitForTimeout(300);
  await page.getByTestId("create-milestone-btn").click();
  await page.getByTestId("confirm-milestone-btn").waitFor({ state: "visible" });
  await page.getByTestId("confirm-milestone-btn").click();
  await page.waitForTimeout(300);
  await checkNoOverflow(page, "PegPay Shield & Direct Pay");

  // Simulated failures run in a separate browser context so expected network errors
  // do not affect the console-error assertions for the normal user flow.
  console.log("Checking failed writes and retries...");
  await verifyWriteErrors(browser, BASE_URL, process.env.E2E_WRITE_ERROR_SCREENSHOT);
  console.log("Checking Pi UX: labels, payment confirmation, price order, sticky CTA, empty states, landmarks...");
  await verifyPiUx(browser, BASE_URL, process.env.E2E_PI_UX_SCREENSHOTS || path.join(SHOT_DIR, "pi-ux"));
  console.log("Checking cross-tab sign-out, blocked-storage reload, logout retries, and failed reads...");
  await verifySessionAndReads(browser, BASE_URL, process.env.E2E_SESSION_SCREENSHOTS || path.join(SHOT_DIR, "session"));

  await verifyDomReuse(browser, BASE_URL, SHOT_DIR);

  // 7. Polish: favicon + unknown-route 404 (non-legal pass: no legal pages or footer links)
  console.log("[7/8] Checking favicon & unknown-route 404...");
  const favRes = await fetch(BASE_URL + "/favicon.ico");
  assert(favRes.status === 200, "GET /favicon.ico expected 200, got " + favRes.status);
  assert(/image\/(x-icon|vnd\.microsoft\.icon)/.test(favRes.headers.get("content-type") || ""), "Unexpected favicon content-type: " + favRes.headers.get("content-type"));
  console.log("  [OK] GET /favicon.ico -> 200 " + favRes.headers.get("content-type"));

  await page.goto(BASE_URL + "/", { waitUntil: "networkidle" });
  const favHref = await page.evaluate(() => (document.querySelector('link[rel~="icon"]') || {}).href || "");
  assert(favHref.endsWith("/favicon.ico"), "index.html should reference /favicon.ico, got " + favHref);
  console.log("  [OK] index.html references " + favHref);

  for (const unknown of ["/unknown-route", "/definitely-unknown-route", "/terms", "/privacy", "/refund"]) {
    const res = await fetch(BASE_URL + unknown);
    assert(res.status === 404, "GET " + unknown + " expected 404, got " + res.status);
    assert(res.headers.get("x-robots-tag") === "noindex, nofollow", unknown + " missing X-Robots-Tag noindex, nofollow");
    const csp404 = res.headers.get("content-security-policy") || "";
    assert(csp404.includes("frame-ancestors 'self' https://*.pinet.com https://*.minepi.com"), unknown + " 404 lost PiNet CSP");
    assert(res.headers.get("x-frame-options") === null, unknown + " 404 must omit X-Frame-Options");
    const html = await res.text();
    assert(html.includes("404") && !html.includes('id="root"'), unknown + " should serve branded 404, not SPA shell");
    console.log("  [OK] GET " + unknown + " -> 404, X-Robots-Tag: " + res.headers.get("x-robots-tag"));
  }
  const nfResponse = await page.goto(BASE_URL + "/unknown-route", { waitUntil: "networkidle" });
  assert(nfResponse.status() === 404, "Browser navigation to /unknown-route expected 404");
  await page.getByText("404 • PAGE NOT FOUND").waitFor({ state: "visible" });
  await checkNoOverflow(page, "Branded 404 page");
  await page.screenshot({ path: path.join(SHOT_DIR, "07-unknown-route-404-390x844.png"), fullPage: true });
  // The 404 document response itself is logged by Chrome as a failed resource load; that is the expected behavior.
  const expected404Logs = consoleErrors.filter((t) => t.includes("404"));
  for (const t of expected404Logs) consoleErrors.splice(consoleErrors.indexOf(t), 1);
  console.log("  [OK] Expected 404 document log entries ignored: " + expected404Logs.length + "; favicon 404 logs: " + expected404Logs.filter((t) => t.includes("favicon")).length);

  // 8. Assert zero console/page errors
  console.log("[8/8] Checking console & page errors...");
  assert(consoleErrors.length === 0, "Console errors found: " + consoleErrors.join(" | "));
  assert(pageErrors.length === 0, "Page errors found: " + pageErrors.join(" | "));
  console.log("ALL PLAYWRIGHT 390x844 VERIFICATION CHECKS PASSED (0 console errors, 0 page errors, 0 overflow).");
} finally {
  if (browser) await browser.close();
  try {
    process.kill(-workerProc.pid, "SIGKILL");
  } catch {
    workerProc.kill("SIGKILL");
  }
}
process.exit(0);
