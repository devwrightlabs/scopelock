import { formatPiEstimate, isValidPiUsdRate } from "./currencyDisplay.ts";
import type {
  JobCategory,
  JobDomain,
  PartsMarkupOutlier,
  Quote,
  QuoteFlag,
  QuoteLineItem,
  ScopeDefinition,
} from "./types.ts";

export interface CategoryTemplate {
  domain: JobDomain;
  category: JobCategory;
  label: string;
  requiredBasics: {
    code: string;
    keywords: string[];
    title: string;
    detail: string;
    question: string;
    severity: "high" | "medium";
  }[];
  defaultIncluded: string[];
  defaultExcluded: string[];
  defaultPunchItems: string[];
}

export const CATEGORY_TEMPLATES: Record<JobCategory, CategoryTemplate> = {
  plumbing: {
    domain: "home",
    category: "plumbing",
    label: "Plumbing",
    requiredBasics: [
      {
        code: "missing_permit",
        keywords: ["permit", "inspection", "code"],
        title: "No permit / inspection mentioned",
        detail: "Water heater, repipe, and main-line work often require city permits.",
        question: "Does this price include all required municipal permits and final inspection sign-off?",
        severity: "high",
      },
      {
        code: "missing_disposal",
        keywords: ["disposal", "haul", "haul-away", "remove old", "removal"],
        title: "No old-unit haul-away / disposal",
        detail: "Contractors sometimes add extra disposal charges to haul away old tanks or pipe.",
        question: "Is removal and disposal of the old unit/debris included in the total?",
        severity: "medium",
      },
      {
        code: "missing_warranty",
        keywords: ["warranty", "guarantee", "year", "months"],
        title: "Missing parts & labor warranty duration",
        detail: "Manufacturer parts warranty does not cover contractor labor if a joint leaks.",
        question: "What is your written workmanship/labor warranty duration in addition to the manufacturer parts warranty?",
        severity: "high",
      },
      {
        code: "missing_cleanup",
        keywords: ["cleanup", "clean up", "drywall", "patch", "restore"],
        title: "No site cleanup / wall access note",
        detail: "Clarify whether drywall cut-outs and floor protection are covered.",
        question: "Will your team protect floors and handle cleanup? If drywall is cut, is patching included or excluded?",
        severity: "medium",
      },
    ],
    defaultIncluded: [
      "All listed fixtures, valves, fittings, and supply lines",
      "Pressure testing and leak verification before sign-off",
      "Removal and disposal of replaced old unit/materials",
      "Work area protection and broom-clean site handoff",
    ],
    defaultExcluded: [
      "Drywall repair, texture matching, or painting beyond access cut",
      "Hidden subfloor water damage or mold remediation discovered after opening walls",
      "Upgrades to main utility meter or city street sewer tap",
    ],
    defaultPunchItems: [
      "Run hot & cold water at full pressure for 5 minutes - zero leaks",
      "Confirm shut-off valve is labeled and accessible",
      "Verify old parts/unit removed and work area clean",
    ],
  },
  roofing: {
    domain: "home",
    category: "roofing",
    label: "Roofing",
    requiredBasics: [
      {
        code: "missing_permit",
        keywords: ["permit", "inspection"],
        title: "No roofing permit listed",
        detail: "Full or partial roof replacements typically require a local building permit.",
        question: "Are all building permits and municipal inspections included in this quote?",
        severity: "high",
      },
      {
        code: "missing_disposal",
        keywords: ["dumpster", "disposal", "tear-off", "tear off", "haul", "magnet"],
        title: "No tear-off / dumpster / nail sweep",
        detail: "Dumpster fees and magnetic nail sweeps are common surprise add-ons.",
        question: "Does this include full tear-off, dumpster rental, haul-away, and a magnetic nail sweep of the yard/driveway?",
        severity: "high",
      },
      {
        code: "missing_decking_rate",
        keywords: ["decking", "plywood", "sheathing", "rot", "per sheet"],
        title: "No unit price for rotten decking",
        detail: "Roofers often add per-sheet charges for damaged plywood decking discovered mid-job.",
        question: "How many sheets of damaged decking are included, and what is the exact fixed price per additional sheet?",
        severity: "high",
      },
      {
        code: "missing_warranty",
        keywords: ["warranty", "workmanship", "guarantee"],
        title: "Missing workmanship warranty",
        detail: "Shingle warranties do not cover flashing or installation leaks.",
        question: "What is your written workmanship warranty in years, and are flashing & ridge vents covered?",
        severity: "high",
      },
    ],
    defaultIncluded: [
      "Complete tear-off of existing roofing layer and underlayment",
      "Synthetic underlayment, ice & water shield, and drip edge flashing",
      "Dumpster rental, debris haul-away, and magnetic nail sweep",
      "Local roofing permit and final inspection",
    ],
    defaultExcluded: [
      "Rotten plywood decking beyond 2 included sheets (billed via written Change Order)",
      "Gutter replacement, fascia board carpentry, or skylight frame replacement",
      "Interior ceiling drywall stain repair",
    ],
    defaultPunchItems: [
      "Inspect valley, chimney, and pipe boot flashing",
      "Confirm driveway & lawn magnetic nail sweep completed",
      "Verify attic inspection shows no daylight or moisture",
    ],
  },
  electrical: {
    domain: "home",
    category: "electrical",
    label: "Electrical",
    requiredBasics: [
      {
        code: "missing_permit",
        keywords: ["permit", "inspection", "nec", "code"],
        title: "No electrical permit / inspection",
        detail: "Unpermitted panel or circuit work can void homeowner insurance.",
        question: "Will you pull the electrical permit and schedule the inspector sign-off under your license?",
        severity: "high",
      },
      {
        code: "missing_warranty",
        keywords: ["warranty", "guarantee", "year"],
        title: "Missing labor & parts warranty",
        detail: "Confirm coverage on breakers, panel hardware, and installation labor.",
        question: "What warranty do you provide on both parts and installation labor?",
        severity: "high",
      },
      {
        code: "missing_cleanup",
        keywords: ["label", "cleanup", "clean up", "drywall", "patch"],
        title: "No panel labeling / wall patching clarity",
        detail: "Every circuit should be clearly labeled and wall cuts clarified upfront.",
        question: "Is full circuit breaker labeling included, and who handles any drywall patching?",
        severity: "medium",
      },
    ],
    defaultIncluded: [
      "UL-listed breakers, wiring, boxes, and grounding per NEC code",
      "Electrical permit and municipal inspection sign-off",
      "Complete typed/printed panel circuit directory labeling",
      "Work area cleanup and old hardware disposal",
    ],
    defaultExcluded: [
      "Utility company transformer or exterior service drop upgrades",
      "Drywall patching, plaster repair, or painting",
      "Smart-home hub programming beyond basic switch function",
    ],
    defaultPunchItems: [
      "Test every new outlet/circuit with GFCI/AFCI tester",
      "Verify panel directory is accurately labeled",
      "Confirm permit inspection sticker/sign-off uploaded",
    ],
  },
  hvac: {
    domain: "home",
    category: "hvac",
    label: "HVAC",
    requiredBasics: [
      {
        code: "missing_permit",
        keywords: ["permit", "inspection", "load calc", "manual j"],
        title: "No permit or sizing check listed",
        detail: "HVAC replacements need permits and proper tonnage sizing.",
        question: "Are the mechanical permit and Manual J load verification included?",
        severity: "high",
      },
      {
        code: "missing_disposal",
        keywords: ["refrigerant", "epa", "disposal", "haul", "recovery"],
        title: "No old unit & refrigerant recovery listed",
        detail: "EPA refrigerant recovery and old condenser haul-away are frequently billed as extra add-ons.",
        question: "Does this include EPA-compliant refrigerant recovery and old unit haul-away?",
        severity: "medium",
      },
      {
        code: "missing_warranty",
        keywords: ["warranty", "parts", "labor", "year"],
        title: "Missing labor warranty terms",
        detail: "10-year manufacturer parts warranties often come with only 1-year labor unless stated.",
        question: "Can you specify both the manufacturer parts warranty and your own labor warranty in years?",
        severity: "high",
      },
    ],
    defaultIncluded: [
      "New equipment with exact model numbers, thermostat, and pad/line-set flush",
      "EPA refrigerant recovery and old unit haul-away",
      "Mechanical permit, startup commissioning, and temperature split test",
    ],
    defaultExcluded: [
      "Full ductwork redesign or asbestos abatement",
      "Main electrical panel upgrade if amperage is insufficient",
      "Attic framing or structural platform rebuild",
    ],
    defaultPunchItems: [
      "Verify cooling/heating delta-T temperature split at vents",
      "Confirm condensate drain line and float switch tested",
      "Collect model/serial numbers for warranty registration",
    ],
  },
  remodel: {
    domain: "home",
    category: "remodel",
    label: "Home Remodel",
    requiredBasics: [
      {
        code: "missing_permit",
        keywords: ["permit", "inspection"],
        title: "No permit responsibility defined",
        detail: "Remodels with plumbing, electrical, or structural changes require permits.",
        question: "Which permits are needed for this remodel and are permit fees included?",
        severity: "high",
      },
      {
        code: "missing_disposal",
        keywords: ["dumpster", "demo", "debris", "haul", "disposal"],
        title: "No demo debris / dumpster included",
        detail: "Demolition haul-away is frequently billed separately mid-project.",
        question: "Are demolition labor, dumpster fees, and haul-away fully included?",
        severity: "medium",
      },
      {
        code: "missing_warranty",
        keywords: ["warranty", "workmanship", "guarantee"],
        title: "Missing workmanship warranty",
        detail: "Tile, grout, cabinetry, and finish carpentry should carry a 1+ year workmanship warranty.",
        question: "What written workmanship warranty do you provide after final walk-through?",
        severity: "high",
      },
      {
        code: "missing_cleanup",
        keywords: ["dust", "protection", "cleanup", "clean up", "final clean"],
        title: "No dust containment / final cleanup",
        detail: "Daily sweep and dust barriers prevent damage to the rest of the home.",
        question: "Will you install dust barriers/floor protection and perform a final broom-clean?",
        severity: "medium",
      },
    ],
    defaultIncluded: [
      "Demolition, debris haul-away, and floor/dust protection",
      "All rough-in and finish labor for listed scope items",
      "Daily jobsite tidy-up and final walk-through punch-list completion",
    ],
    defaultExcluded: [
      "Owner-supplied finish fixtures unless listed in allowances",
      "Hidden structural rot, termite, or mold remediation behind walls",
      "Design revisions beyond agreed revision cap",
    ],
    defaultPunchItems: [
      "Inspect tile/grout, caulk lines, and cabinet door alignment",
      "Test all fixtures, drawers, and lighting under load",
      "Confirm debris removed and floors protected/clean",
    ],
  },
  brakes: {
    domain: "auto",
    category: "brakes",
    label: "Auto Brakes",
    requiredBasics: [
      {
        code: "missing_parts_grade",
        keywords: ["oem", "ceramic", "aftermarket", "brand", "rotor", "pad"],
        title: "Parts grade (OEM vs. aftermarket) unclear",
        detail: "Shops may quote economy pads at OEM prices unless parts grade is specified.",
        question: "Are you installing OEM or premium ceramic aftermarket pads/rotors, and what brand?",
        severity: "high",
      },
      {
        code: "missing_warranty",
        keywords: ["warranty", "miles", "month", "year"],
        title: "Missing miles/months warranty",
        detail: "Brake jobs should specify both mileage and time warranty on parts and labor.",
        question: "What is your parts-and-labor warranty in both months and miles?",
        severity: "high",
      },
      {
        code: "missing_shop_fees",
        keywords: ["shop supplies", "fluid", "bleed", "disposal", "flush", "hardware"],
        title: "Hardware kit / brake fluid / shop fees unclear",
        detail: "Caliper slide lube, hardware clips, and shop supply fees often pad the final bill.",
        question: "Does this total include new hardware clips, caliper slide lubrication, brake fluid top-off/bleed, and all shop/disposal fees?",
        severity: "medium",
      },
    ],
    defaultIncluded: [
      "Front/rear pads & rotors (specified grade) plus new abutment hardware clips",
      "Caliper slide pin cleaning and high-temp lubrication",
      "Brake fluid level check/bleed and road-test verification",
      "Old parts disposal and all shop supplies",
    ],
    defaultExcluded: [
      "Seized caliper replacement or brake line corrosion repair (requires Change Order)",
      "ABS wheel speed sensor or master cylinder replacement",
      "Wheel alignment or tire replacement",
    ],
    defaultPunchItems: [
      "Test-drive confirms zero squeal, pulsation, or pulling",
      "Inspect old replaced parts or photo proof before disposal",
      "Confirm lug nuts torqued to factory spec and zero dash warning lights",
    ],
  },
  transmission: {
    domain: "auto",
    category: "transmission",
    label: "Transmission",
    requiredBasics: [
      {
        code: "missing_warranty",
        keywords: ["warranty", "miles", "year", "month"],
        title: "Missing written mileage & time warranty",
        detail: "Transmission rebuilds/replacements must specify exact miles & months covered.",
        question: "What is the exact written warranty (months and miles) on parts and labor, and is it nationwide or shop-only?",
        severity: "high",
      },
      {
        code: "missing_parts_grade",
        keywords: ["rebuilt", "reman", "used", "oem", "new", "torque converter"],
        title: "Unit type (reman vs. used vs. rebuild) unclear",
        detail: "Clarify whether the torque converter and cooler flush are included.",
        question: "Is this a remanufactured, rebuilt, or used unit, and does it include a new torque converter and cooler line flush?",
        severity: "high",
      },
      {
        code: "missing_diag_credit",
        keywords: ["diagnostic", "teardown", "credit", "fluid", "relearn"],
        title: "Diagnostic fee credit / TCM relearn unclear",
        detail: "Ask if the diagnostic fee applies toward the repair and if TCM programming is included.",
        question: "Is the diagnostic fee credited toward this repair, and is fluid + TCM adaptive relearn included?",
        severity: "medium",
      },
    ],
    defaultIncluded: [
      "Specified transmission assembly + torque converter + OEM-spec fluid",
      "Transmission cooler flush and TCM adaptive shift relearn",
      "Road test and post-install leak inspection",
    ],
    defaultExcluded: [
      "Broken mounts, flywheel/flexplate, or external wiring harness damage (requires Change Order)",
      "Towing or rental car expenses",
    ],
    defaultPunchItems: [
      "Road test confirms smooth upshift/downshift across all gears",
      "Confirm zero fluid drips after 15-minute warm-up",
      "Verify written warranty mileage/date recorded on invoice",
    ],
  },
  bodywork: {
    domain: "auto",
    category: "bodywork",
    label: "Auto Body & Paint",
    requiredBasics: [
      {
        code: "missing_parts_grade",
        keywords: ["oem", "capa", "aftermarket", "used", "lkq"],
        title: "Panel type (OEM vs. CAPA/aftermarket) unclear",
        detail: "Non-OEM panels can have fitment gaps unless agreed in advance.",
        question: "Are replacement panels OEM, CAPA-certified aftermarket, or recycled LKQ?",
        severity: "high",
      },
      {
        code: "missing_blend_adas",
        keywords: ["blend", "clearcoat", "clear coat", "adas", "calibration", "sensor"],
        title: "Paint blending & ADAS calibration unclear",
        detail: "Adjacent panel blending and radar/camera recalibration are frequent surprise add-ons.",
        question: "Does this include adjacent panel color blending, clearcoat, and any required ADAS sensor calibration?",
        severity: "high",
      },
      {
        code: "missing_warranty",
        keywords: ["warranty", "lifetime", "paint", "peel"],
        title: "Missing paint & workmanship warranty",
        detail: "Reputable body shops guarantee paint adhesion and color match.",
        question: "What warranty covers paint peeling, fading, and bodywork?",
        severity: "medium",
      },
    ],
    defaultIncluded: [
      "Listed panel repair/replacement, primer, basecoat, and clearcoat",
      "Color-match blending and post-paint buff/polish",
      "Reassembly of trim, clips, and exterior wash",
    ],
    defaultExcluded: [
      "Hidden structural frame pull or supplemental damage behind bumper cover (requires photo Change Order)",
      "Pre-existing unrelated scratches or dents on other panels",
    ],
    defaultPunchItems: [
      "Inspect paint color match in direct sunlight from 3 angles",
      "Check panel gaps, trim clips, and trunk/door alignment",
      "Confirm parking sensors/cameras function with no dash alerts",
    ],
  },
  diagnostics: {
    domain: "auto",
    category: "diagnostics",
    label: "Auto Diagnostics & Engine",
    requiredBasics: [
      {
        code: "missing_diag_credit",
        keywords: ["diagnostic", "credit", "waive", "applied"],
        title: "Diagnostic fee credit not stated",
        detail: "Many shops credit the diagnostic fee if you approve the repair with them.",
        question: "Will the diagnostic fee be credited toward the repair if I proceed with your shop?",
        severity: "medium",
      },
      {
        code: "missing_parts_grade",
        keywords: ["oem", "aftermarket", "brand", "genuine", "sensor"],
        title: "Replacement part brand/grade not specified",
        detail: "Cheap aftermarket sensors frequently trigger repeat check-engine lights.",
        question: "Will you use OEM/genuine parts or aftermarket, and what exact part brand?",
        severity: "high",
      },
      {
        code: "missing_warranty",
        keywords: ["warranty", "miles", "year", "month"],
        title: "Missing repair warranty",
        detail: "Confirm parts and labor coverage if the fault code returns.",
        question: "What parts and labor warranty covers this repair if the same fault code returns?",
        severity: "high",
      },
    ],
    defaultIncluded: [
      "Full OBD-II scan report, root-cause test results, and listed component replacement",
      "Code clear and post-repair readiness drive cycle verification",
    ],
    defaultExcluded: [
      "Secondary unrelated fault codes uncovered after primary repair (requires Change Order)",
      "Software module flashing at dealer if proprietary lock applies",
    ],
    defaultPunchItems: [
      "Verify check-engine light is off and scan shows zero active codes",
      "Receive printout or photo of pre- and post-repair scan",
      "Confirm old failed part shown or photographed",
    ],
  },
};

export function createDefaultScope(category: JobCategory, title: string): ScopeDefinition {
  const tpl = CATEGORY_TEMPLATES[category] || CATEGORY_TEMPLATES.plumbing;
  return {
    summary: title || tpl.label + " Scope of Work",
    included: [...tpl.defaultIncluded],
    excluded: [...tpl.defaultExcluded],
    maxRevisions: 2,
    revisionsUsed: 0,
    allowanceCapUsd: 250,
    allowanceUsedUsd: 0,
    warrantyTerms: "12-month written workmanship & labor warranty + manufacturer parts warranty",
    timelineTerms: "Work begins within 5 business days of dual sign-off; completed in 2 business days",
    cleanupAndDisposal: "Full haul-away of old parts/debris and broom-clean handoff included",
    paymentScheduleNote: "Direct non-custodial Pi payment upon milestone sign-off; zero platform escrow",
  };
}

export interface ParsedQuoteResult {
  lineItems: QuoteLineItem[];
  partsTotal: number;
  laborTotal: number;
  otherTotal: number;
  totalAmount: number;
  warrantyText: string;
  timelineText: string;
  flags: QuoteFlag[];
  /** Exact Pi values entered on each line item, parallel to lineItems. */
  enteredPi?: {
    lines: (number | null)[];
    explicitTotal: number | null;
    hasExplicitTotal: boolean;
  };
}

function classifyLineItem(desc: string): QuoteLineItem["category"] {
  const d = desc.toLowerCase();
  if (/permit|inspection|filing/.test(d)) return "permit";
  if (/disposal|haul|dumpster|debris|removal/.test(d)) return "disposal";
  if (/allowance|tbd|estimate|contingenc|misc|approx/.test(d)) return "allowance";
  if (/labor|install|hour|hrs|tech|service|diagnostic|tear-off|tear off|paint|prep|work/.test(d)) return "labor";
  if (/part|unit|heater|valve|pipe|shingle|pad|rotor|breaker|panel|compressor|sensor|kit|material|supply|fluid|filter|assembly/.test(d)) return "parts";
  return "other";
}

const PI_AMOUNT = /(?:^|[^a-z0-9.,])([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)\s*(?:pi\b|π)/i;

export function parseQuoteText(rawText: string, category: JobCategory, piUsdRate?: number | null): ParsedQuoteResult {
  const text = (rawText || "").trim();
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const lineItems: QuoteLineItem[] = [];

  let explicitTotal: number | null = null;
  let explicitTotalPi: number | null = null;
  const enteredLines: (number | null)[] = [];
  let warrantyText = "";
  let timelineText = "";

  for (const line of lines) {
    const lower = line.toLowerCase();

    if (!warrantyText && /warranty|guarantee/.test(lower)) {
      warrantyText = line.replace(/^warranty\s*[:\-]\s*/i, "").trim();
    }
    if (!timelineText && /timeline|duration|days?|hours?|completion|turnaround|schedule/.test(lower) && !/\$/.test(line) && !(isValidPiUsdRate(piUsdRate) && PI_AMOUNT.test(line))) {
      timelineText = line.replace(/^(timeline|duration|schedule)\s*[:\-]\s*/i, "").trim();
    }

    const dollarMatch = line.match(/\$\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/);
    const piMatch = !dollarMatch && isValidPiUsdRate(piUsdRate) ? line.match(PI_AMOUNT) : null;
    let moneyMatch: [string, string] | null = dollarMatch ? [dollarMatch[0], dollarMatch[1]] : null;
    const plainMatch = /:\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)\s*$/.exec(line);
    if (!moneyMatch && plainMatch) moneyMatch = [plainMatch[1], plainMatch[1]];
    let linePi: number | null = null;
    if (piMatch) {
      linePi = Number(piMatch[1].replace(/,/g, ""));
      moneyMatch = [piMatch[0].slice(piMatch[0].indexOf(piMatch[1])), piMatch[1]];
    }
    if (moneyMatch) {
      const entered = Number(moneyMatch[1].replace(/,/g, ""));
      const amount = linePi !== null && isValidPiUsdRate(piUsdRate) ? linePi * piUsdRate : entered;
      if (!Number.isFinite(amount) || amount <= 0) continue;

      if (/^(grand\s+)?total\b|^estimate\s+total\b|^quote\s+total\b/i.test(lower)) {
        explicitTotal = amount;
        explicitTotalPi = linePi;
        continue;
      }

      const desc =
        line
          .replace(moneyMatch[0], "")
          .replace(/[:\-\u2013\u2014]+\s*$/, "")
          .replace(/^\s*[-*\u2022]\s*/, "")
          .trim() || "Line item";

      lineItems.push({
        description: desc,
        category: classifyLineItem(desc),
        amount,
      });
      enteredLines.push(linePi);
    }
  }

  let partsTotal = 0;
  let laborTotal = 0;
  let otherTotal = 0;
  for (const item of lineItems) {
    if (item.category === "parts") partsTotal += item.amount;
    else if (item.category === "labor") laborTotal += item.amount;
    else otherTotal += item.amount;
  }

  const summed = Math.round((partsTotal + laborTotal + otherTotal) * 100) / 100;
  const totalAmount = explicitTotal && explicitTotal > 0 ? explicitTotal : summed;

  if (lineItems.length === 0 && totalAmount > 0) {
    otherTotal = totalAmount;
  }

  const flags = analyzeQuoteFlags(
    {
      rawText: text,
      lineItems,
      warrantyText,
      timelineText,
      partsTotal,
      laborTotal,
      totalAmount,
    },
    category
  );

  const hasEnteredPi = explicitTotalPi !== null || enteredLines.some((value) => value !== null);
  const reference = (amount: number) => hasEnteredPi ? amount : Math.round(amount * 100) / 100;
  const preciseTotal = explicitTotal && explicitTotal > 0 ? explicitTotal : partsTotal + laborTotal + otherTotal;
  return {
    ...(hasEnteredPi
      ? { enteredPi: { lines: enteredLines, explicitTotal: explicitTotalPi, hasExplicitTotal: explicitTotal !== null && explicitTotal > 0 } }
      : {}),
    lineItems,
    partsTotal: reference(partsTotal),
    laborTotal: reference(laborTotal),
    otherTotal: reference(otherTotal),
    totalAmount: hasEnteredPi ? preciseTotal : Math.round(totalAmount * 100) / 100,
    warrantyText: warrantyText || "Not specified",
    timelineText: timelineText || "Not specified",
    flags,
  };
}

export function analyzeQuoteFlags(
  quote: {
    rawText: string;
    lineItems: QuoteLineItem[];
    warrantyText: string;
    timelineText: string;
    partsTotal: number;
    laborTotal: number;
    totalAmount: number;
  },
  category: JobCategory
): QuoteFlag[] {
  const tpl = CATEGORY_TEMPLATES[category] || CATEGORY_TEMPLATES.plumbing;
  const corpus = [
    quote.rawText,
    quote.warrantyText,
    quote.timelineText,
    ...quote.lineItems.map((i) => i.description),
  ]
    .join(" ")
    .toLowerCase();

  const flags: QuoteFlag[] = [];

  for (const req of tpl.requiredBasics) {
    const found = req.keywords.some((kw) => corpus.includes(kw.toLowerCase()));
    if (!found) {
      flags.push({
        code: req.code,
        severity: req.severity,
        title: req.title,
        detail: req.detail,
        suggestedQuestion: req.question,
      });
    }
  }

  const hasVagueAllowance =
    /\b(tbd|to be determined|allowance|approx|approximately|plus materials|as needed|subject to change|time and materials|t&m)\b/i.test(
      corpus
    ) || quote.lineItems.some((i) => i.category === "allowance");

  if (hasVagueAllowance) {
    flags.push({
      code: "vague_allowance",
      severity: "high",
      title: "Vague allowance / TBD clause detected",
      detail: "Open-ended allowances or TBD wording often turn into surprise mid-job bills.",
      suggestedQuestion:
        "Can you convert the TBD/allowance line into a fixed cap and confirm any overage requires my written Change Order approval first?",
    });
  }

  if (!quote.timelineText || quote.timelineText === "Not specified") {
    flags.push({
      code: "missing_timeline",
      severity: "medium",
      title: "No completion timeline stated",
      detail: "Without a start and completion window, jobs can drag for weeks.",
      suggestedQuestion: "What is your expected start date and total completion timeline in business days?",
    });
  }

  if (quote.lineItems.length <= 1 && quote.totalAmount > 0 && quote.partsTotal === 0 && quote.laborTotal === 0) {
    flags.push({
      code: "lump_sum_unitemized",
      severity: "medium",
      title: "Unitemized lump-sum quote",
      detail: "Lump-sum quotes hide parts markups and make apples-to-apples comparison hard.",
      suggestedQuestion: "Could you break this quote into separate line items for parts/materials and labor?",
    });
  }

  return flags;
}

export function detectPartsMarkupOutliers(quotes: Quote[]): PartsMarkupOutlier[] {
  const withParts = quotes.filter((q) => q.partsTotal > 0);
  if (withParts.length < 2) return [];

  const sortedParts = [...withParts].map((q) => q.partsTotal).sort((a, b) => a - b);
  const benchmark =
    sortedParts.length >= 3
      ? sortedParts[Math.floor(sortedParts.length / 2)]
      : sortedParts[0];

  if (benchmark <= 0) return [];

  const outliers: PartsMarkupOutlier[] = [];
  for (const q of withParts) {
    const diff = q.partsTotal - benchmark;
    const pct = Math.round((diff / benchmark) * 100);
    if (pct >= 25 && diff >= 40) {
      outliers.push({
        quoteId: q.id,
        contractorName: q.contractorName,
        partsTotal: q.partsTotal,
        benchmarkParts: benchmark,
        markupPercent: pct,
        dollarDiff: Math.round(diff * 100) / 100,
      });
    }
  }
  return outliers;
}

export function buildNegotiationScript(
  contractorName: string,
  jobTitle: string,
  flags: QuoteFlag[],
  outlier?: PartsMarkupOutlier,
  piUsdRate?: number | null
): string {
  const questions = flags.map((f, idx) => (idx + 1) + ". " + f.suggestedQuestion);
  if (outlier) {
    questions.push(
      (questions.length + 1) +
        ". Your parts line (" +
        formatPiEstimate(outlier.partsTotal, piUsdRate, { withEstimateTag: true }) +
        ") is ~" +
        outlier.markupPercent +
        "% above another quote for the same job - could you share the exact part model/brand or itemize the parts?"
    );
  }
  if (questions.length === 0) {
    questions.push("1. Everything looks clear - can you confirm your license/insurance certificate and earliest start date?");
  }
  return [
    "Hi " +
      contractorName +
      ', thanks for sending your quote for "' +
      jobTitle +
      '". Before I lock in the job, could you clarify ' +
      (questions.length === 1 ? "this quick point" : "these quick points") +
      " in writing?",
    "",
    ...questions,
    "",
    "Once confirmed, I can send over a 1-tap ScopeLock summary so we are both protected. Thanks!",
  ].join("\n");
}

export const SAMPLE_QUOTES_BY_DOMAIN: Record<
  JobDomain,
  {
    contractorName: string;
    contractorPhone: string;
    contractorPiUsername: string;
    rawText: string;
    verifiedPro?: boolean;
  }[]
> = {
  home: [
    {
      contractorName: "RapidFlow Plumbing Co.",
      contractorPhone: "(555) 234-8910",
      contractorPiUsername: "rapidflow_pro",
      rawText: [
        "50-gal Rheem Water Heater Parts: $1,420",
        "Valves & copper fittings parts: $280",
        "Installation Labor (4 hrs): $620",
        "Misc materials allowance TBD: $180",
        "Total: $2,500",
      ].join("\n"),
    },
    {
      contractorName: "Harborline Mechanical",
      contractorPhone: "(555) 891-4422",
      contractorPiUsername: "harborline_mech",
      verifiedPro: true,
      rawText: [
        "50-gal Rheem Water Heater Parts: $980",
        "Brass shutoff valve & expansion tank parts: $190",
        "Installation Labor: $680",
        "City permit & inspection: $145",
        "Old tank haul-away & disposal + site cleanup: $95",
        "Warranty: 6-year manufacturer parts, 2-year written labor warranty",
        "Timeline: 1 business day completion",
        "Total: $2,090",
      ].join("\n"),
    },
  ],
  auto: [
    {
      contractorName: "Metro Quick Brake & Tire",
      contractorPhone: "(555) 301-7740",
      contractorPiUsername: "metro_brakes",
      rawText: [
        "Front & rear brake pads + rotors parts: $690",
        "Brake installation labor: $340",
        "Shop supplies allowance TBD: $85",
        "Total: $1,115",
      ].join("\n"),
    },
    {
      contractorName: "Apex Independent Auto",
      contractorPhone: "(555) 612-9033",
      contractorPiUsername: "apex_auto_pro",
      verifiedPro: true,
      rawText: [
        "OEM Akebono ceramic pads & coated rotors parts: $440",
        "New hardware clips & brake fluid bleed: $65",
        "Brake installation labor: $360",
        "Warranty: 24 months / 24,000 miles parts & labor",
        "Timeline: Same-day 3 hours",
        "Total: $865",
      ].join("\n"),
    },
  ],
};
