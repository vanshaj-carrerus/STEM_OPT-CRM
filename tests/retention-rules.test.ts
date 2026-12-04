import { describe, expect, it } from "vitest";
import { addYearsUtc, documentRecordType, evaluateRetention, isClosedStage, validReason } from "@/lib/retention/rules";

const closed = new Date("2020-03-15T12:00:00Z");

describe("retention rules (pure)", () => {
  it("is eligible only after the configured period has elapsed since the candidate was closed", () => {
    expect(evaluateRetention({ policyYears: 3, closedAt: closed, onHold: false, purged: false, now: new Date("2023-03-14T00:00:00Z") }).status).toBe("within_retention");
    const d = evaluateRetention({ policyYears: 3, closedAt: closed, onHold: false, purged: false, now: new Date("2023-03-15T12:00:00Z") });
    expect(d.status).toBe("eligible");
    expect(d.eligibleOn).toBe("2023-03-15");
  });

  it("a legal hold always wins, even over an eligible record", () => {
    expect(evaluateRetention({ policyYears: 1, closedAt: closed, onHold: true, purged: false, now: new Date("2030-01-01") }).status).toBe("legal_hold");
  });

  it("0 years (or no policy) means 'not defined — never delete'", () => {
    expect(evaluateRetention({ policyYears: 0, closedAt: closed, onHold: false, purged: false, now: new Date("2090-01-01") }).status).toBe("no_policy");
    expect(evaluateRetention({ policyYears: undefined, closedAt: closed, onHold: false, purged: false }).status).toBe("no_policy");
  });

  it("nothing about an open candidate is ever eligible", () => {
    expect(evaluateRetention({ policyYears: 1, closedAt: null, onHold: false, purged: false, now: new Date("2090-01-01") }).status).toBe("not_closed");
  });

  it("already-disposed records are reported as such before anything else", () => {
    expect(evaluateRetention({ policyYears: 1, closedAt: closed, onHold: true, purged: true }).status).toBe("already_purged");
  });

  it("29 February clamps to 28 February in a non-leap year instead of rolling into March", () => {
    expect(addYearsUtc(new Date("2020-02-29T00:00:00Z"), 1).toISOString().slice(0, 10)).toBe("2021-02-28");
    expect(addYearsUtc(new Date("2020-02-29T00:00:00Z"), 4).toISOString().slice(0, 10)).toBe("2024-02-29");
  });

  it("only offboarded/archived are closed stages; payroll_tax documents use the payroll policy", () => {
    expect(isClosedStage("offboarded")).toBe(true);
    expect(isClosedStage("archived")).toBe(true);
    expect(isClosedStage("active")).toBe(false);
    expect(documentRecordType("payroll_tax")).toBe("payroll_records");
    expect(documentRecordType("immigration")).toBe("immigration_documents");
  });

  it("a reason must be at least 10 characters", () => {
    expect(validReason("too short")).toBe(false);
    expect(validReason("Counsel approved ref #4412")).toBe(true);
    expect(validReason("   ")).toBe(false);
  });
});
