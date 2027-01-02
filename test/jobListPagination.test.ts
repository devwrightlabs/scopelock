import { buildDirectPaymentRequestCard } from "../shared/pegpay.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { handleFetch } from "../worker/app.ts";
import { MemoryScopeLockRepo } from "../worker/db.ts";
import { ActionProvider } from "../src/components/Actions.tsx";
import { JobList } from "../src/components/JobList.tsx";
import { PegPayPanel } from "../src/components/PegPayPanel.tsx";
import { JOBS_PER_PAGE, paginate } from "../src/lib/pagination.ts";
import { buildQrCells } from "../src/lib/qr.ts";
import { memoryDenylist } from "./helpers/sessionDenylist.ts";
import type { Job, User } from "../shared/types.ts";

let baseJob: Job;
let user: User;

beforeAll(async () => {
  const repo = new MemoryScopeLockRepo();
  const env = { SESSION_DENYLIST: memoryDenylist(), ALLOW_LOCAL_SANDBOX_AUTH: "true", SESSION_SECRET: "test-secret" };
  const login = await handleFetch(
    new Request("http://127.0.0.1/api/auth/demo", { method: "POST", body: "{}" }),
    env,
    { repo }
  );
  const session = (await login.json()) as { user: User; sessionToken: string };
  user = session.user;
  const created = await handleFetch(
    new Request("http://127.0.0.1/api/jobs", {
      method: "POST",
      headers: { Authorization: "Bearer " + session.sessionToken, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Repair", domain: "home", category: "plumbing", propertyOrVehicle: "Kitchen" }),
    }),
    env,
    { repo }
  );
  baseJob = ((await created.json()) as { job: Job }).job;
});

const noop = () => {};
function jobs(count: number): Job[] {
  return Array.from({ length: count }, (_, i) => ({
    ...baseJob,
    id: "job_" + i,
    title: "Repair " + i,
  }));
}
function renderList(list: Job[], state: { loading?: boolean; error?: string } = {}) {
  return renderToStaticMarkup(
    createElement(
      ActionProvider,
      null,
      createElement(JobList, {
        jobs: list.map((job) => ({ ...job, priceUsd: null })),
        piUsdRate: 0.05,
        loading: state.loading ?? false,
        error: state.error ?? null,
        onRetry: noop,
        onSelectJob: noop,
        onCreateJob: async () => {},
      })
    )
  );
}
const cards = (html: string) => [...html.matchAll(/data-testid="job-card-(?!price-)([^"]+)"/g)].map((m) => m[1]);
const elements = (html: string) => (html.match(/<[a-z][^>]*>/gi) || []).length;

describe("Bounded job list rendering", () => {
  it("renders the same bounded number of jobs as the collection grows", () => {
    const small = renderList(jobs(JOBS_PER_PAGE + 1));
    const large = renderList(jobs(500));
    expect(cards(small)).toHaveLength(JOBS_PER_PAGE);
    expect(cards(large)).toHaveLength(JOBS_PER_PAGE);
    expect(elements(large)).toBe(elements(small));
    expect(large).toContain("Showing 1–8 of 500 jobs");
  });

  it("makes every job reachable through pagination exactly once", () => {
    const list = jobs(19);
    const seen: string[] = [];
    const pages = paginate(list, 0, JOBS_PER_PAGE).pageCount;
    for (let page = 0; page < pages; page++) {
      seen.push(...paginate(list, page, JOBS_PER_PAGE).visible.map((j) => j.id));
    }
    expect(seen).toEqual(list.map((j) => j.id));
    expect(paginate(list, 2, JOBS_PER_PAGE)).toMatchObject({ start: 16, end: 19 });
  });

  it("clamps a page that no longer exists", () => {
    const list = jobs(9);
    expect(paginate(list, 4, JOBS_PER_PAGE).visible.map((j) => j.id)).toEqual(["job_8"]);
    expect(paginate([], 0, JOBS_PER_PAGE).visible).toEqual([]);
  });

  it("keeps empty, loading, error, and single-page states", () => {
    expect(renderList([])).toContain("No repair jobs yet");
    const loading = renderList([], { loading: true });
    expect(loading).toContain('aria-label="Loading"');
    expect(loading).not.toContain("No repair jobs yet");
    expect(renderList(jobs(3), { error: "Could not load your jobs." })).toContain("Could not load your jobs.");
    const single = renderList(jobs(JOBS_PER_PAGE));
    expect(cards(single)).toHaveLength(JOBS_PER_PAGE);
    expect(single).not.toContain("job-list-pagination");
  });

  it("draws each payment code as one path containing every original cell", () => {
    const milestone = {
      id: "ms_1",
      jobId: baseJob.id,
      title: "Deposit",
      amountUsd: 100,
      contractorPiUsername: "contractor",
      status: "requested" as const,
      receiptTxid: "",
      createdAt: baseJob.createdAt,
    };
    const html = renderToStaticMarkup(
      createElement(
        ActionProvider,
        null,
        createElement(PegPayPanel, {
          user,
          job: baseJob,
          bundle: { job: baseJob, quotes: [], scopeVersions: [], contractorLinks: [], changeOrders: [], photos: [], punchItems: [], milestones: [milestone] },
          milestones: [milestone],
          piUsdRate: 0.05,
          onUnlockOffer: async () => {},
          onAddMilestone: async () => {},
          onConfirmMilestone: async () => {},
          onNotify: noop,
        })
      )
    );
    const svg = html.match(/<svg[^>]*aria-label="Direct Pi payment QR"[^>]*>(.*?)<\/svg>/)?.[1];
    expect(svg).toBeTruthy();
    expect(svg!.match(/<rect /g)).toHaveLength(1);
    expect(svg!.match(/<path /g)).toHaveLength(1);
    const cells = [...svg!.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((m) => [Number(m[2]), Number(m[1])]);
    expect(cells.length).toBeGreaterThan(0);
    const card = buildDirectPaymentRequestCard({
      contractorPiUsername: milestone.contractorPiUsername,
      amountUsd: milestone.amountUsd,
      jobTitle: baseJob.title,
      milestoneTitle: milestone.title,
      piUsdRate: 0.05,
    });
    const expected = buildQrCells(card.piPayUri, 15).flatMap((row, r) =>
      row.flatMap((on, c) => (on ? [[r, c]] : []))
    );
    expect(cells).toEqual(expected);
  });
});
