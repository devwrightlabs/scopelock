export const DEFAULT_PI_USD_RATE = 0.05711;

export interface PegPayOffer {
  id: "free" | "project_shield" | "pro_contractor";
  name: string;
  usdPrice: number;
  billingLabel: string;
  tagline: string;
  features: string[];
  badge?: string;
}

export const PEGPAY_OFFERS: PegPayOffer[] = [
  {
    id: "free",
    name: "First Quote Check",
    usdPrice: 0,
    billingLabel: "Free",
    tagline: "Compare your first job quotes and spot missing basics",
    features: [
      "1 active job with Multi-Quote X-Ray",
      "Missing-basics & parts markup outlier flags",
      "Auto-generated contractor clarifying questions",
    ],
  },
  {
    id: "project_shield",
    name: "Project Shield",
    usdPrice: 2.99,
    billingLabel: "One-time per job",
    tagline: "Full mid-job change-order armor & small-claims evidence pack",
    badge: "Most Popular",
    features: [
      "Timestamped Dual-Signed Scope of Work PDF + SHA-256 hash",
      "Zero-login Contractor Change-Order Shield link",
      "Dated Before/During/After photo log & Punch-List sign-off",
      "1-tap Dispute / Small-Claims Evidence Pack PDF",
    ],
  },
  {
    id: "pro_contractor",
    name: "Pro Contractor Verified",
    usdPrice: 9.99,
    billingLabel: "Monthly",
    tagline: "Verified-Quote badge, unlimited jobs & zero-custody payment cards",
    features: [
      "Verified Pro Quote badge on every submitted bid",
      "Unlimited active Home & Auto jobs + Scope templates",
      "Direct zero-custody Pi Payment-Request Cards",
      "Priority dispute dossier exports",
    ],
  },
];

export function usdToPi(usdAmount: number, piUsdRate = DEFAULT_PI_USD_RATE): number {
  const rate = Number.isFinite(piUsdRate) && piUsdRate > 0 ? piUsdRate : DEFAULT_PI_USD_RATE;
  if (!Number.isFinite(usdAmount) || usdAmount <= 0) return 0;
  return Math.round((usdAmount / rate) * 100) / 100;
}

export function formatPiOnly(usdAmount: number, piUsdRate = DEFAULT_PI_USD_RATE): string {
  if (usdAmount <= 0) return "0 Pi";
  const pi = usdToPi(usdAmount, piUsdRate);
  return pi.toFixed(2) + " Pi";
}

export interface DirectPaymentRequestCard {
  contractorPiUsername: string;
  piAmount: number;
  piFormatted: string;
  memo: string;
  piPayUri: string;
  custodyNotice: string;
}

export function buildDirectPaymentRequestCard(params: {
  contractorPiUsername: string;
  amountUsd: number;
  jobTitle: string;
  milestoneTitle: string;
  piUsdRate?: number;
  exactPi?: number;
}): DirectPaymentRequestCard {
  const cleanHandle = (params.contractorPiUsername || "contractor").replace(/^@+/, "").trim();
  const piAmount = params.exactPi !== undefined ? params.exactPi : usdToPi(params.amountUsd, params.piUsdRate);
  const memo = ("ScopeLock: " + params.jobTitle + " - " + params.milestoneTitle).slice(0, 80);
  const piPayUri =
    "pi://pay?to=" +
    encodeURIComponent(cleanHandle) +
    "&amount=" +
    piAmount.toFixed(2) +
    "&memo=" +
    encodeURIComponent(memo);
  return {
    contractorPiUsername: "@" + cleanHandle,
    piAmount,
    piFormatted: piAmount.toFixed(2) + " Pi",
    memo,
    piPayUri,
    custodyNotice:
      "Direct peer-to-peer payment straight to the contractor Pi wallet. ScopeLock never holds escrow or routes funds.",
  };
}
