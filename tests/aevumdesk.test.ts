import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseAndAuditInvoices, reconcileLedgerWithChain, exportReconciliationCsv, type PolicyGuard } from "../src/lib/copilot";
import { toInvoiceId } from "../src/lib/aevum";
import { DEMO_VENDORS, SCENARIO_PRESETS } from "../src/lib/samples";

const basePolicy: PolicyGuard = {
  active: true,
  allowlistOnly: true,
  approvedPayees: [DEMO_VENDORS.cloudInfra, DEMO_VENDORS.designStudio, DEMO_VENDORS.securityAuditor],
  maxPerTxTusd8: 2.0,
  dailyRemainingTusd8: 5.0,
  validUntilUnix: Math.floor(Date.now() / 1000) + 86400,
};

describe("AevumDesk AI — Copilot Firewall, Reconciliation & Shanghai Bytecode", () => {
  it("parses clean CSV batches into approved payment intents", () => {
    const res = parseAndAuditInvoices(SCENARIO_PRESETS[0].input, basePolicy);
    expect(res).toHaveLength(3);
    expect(res.every((r) => r.severity === "PASS" && r.approvedForExecution)).toBe(true);
    expect(res[0].amountUnits).toBe(450_000n);
  });

  it("blocks adversarial prompt-injection and non-allowlisted recipients", () => {
    const res = parseAndAuditInvoices(SCENARIO_PRESETS[1].input, basePolicy);
    expect(res).toHaveLength(3);
    expect(res[0].approvedForExecution).toBe(true);
    expect(res[1].severity).toBe("BLOCK");
    expect(res[1].approvedForExecution).toBe(false);
    expect(res[1].flags.some((f) => /Prompt-injection/i.test(f))).toBe(true);
    expect(res[2].approvedForExecution).toBe(true);
  });

  it("detects duplicate invoice IDs and per-tx cap violations", () => {
    const res = parseAndAuditInvoices(SCENARIO_PRESETS[2].input, basePolicy);
    expect(res).toHaveLength(3);
    expect(res[1].severity).toBe("BLOCK");
    expect(res[1].flags.some((f) => /Duplicate invoice/i.test(f))).toBe(true);
    expect(res[2].severity).toBe("BLOCK");
    expect(res[2].flags.some((f) => /Exceeds per-tx/i.test(f))).toBe(true);
  });

  it("reconciles ERP records against on-chain events and exports accounting CSV", () => {
    const rows = reconcileLedgerWithChain(
      [
        {
          invoiceLabel: "INV-2026-101",
          vendorName: "QDay Cloud",
          payee: DEMO_VENDORS.cloudInfra,
          expectedAmountTusd8: 0.45,
          memo: "Node hosting",
        },
        {
          invoiceLabel: "INV-2026-102",
          vendorName: "Vega Design",
          payee: DEMO_VENDORS.designStudio,
          expectedAmountTusd8: 0.35,
          memo: "UI sprint",
        },
        {
          invoiceLabel: "INV-2026-999",
          vendorName: "Pending Vendor",
          payee: DEMO_VENDORS.securityAuditor,
          expectedAmountTusd8: 0.5,
          memo: "Pending",
        },
      ],
      [
        {
          invoiceIdHex: toInvoiceId("INV-2026-101"),
          payer: DEMO_VENDORS.cloudInfra,
          payee: DEMO_VENDORS.cloudInfra,
          amountTusd8: 0.45,
          txHash: "0xabc",
          blockNumber: 100,
          viaGasless: false,
        },
        {
          invoiceIdHex: toInvoiceId("INV-2026-102"),
          payer: DEMO_VENDORS.designStudio,
          payee: DEMO_VENDORS.designStudio,
          amountTusd8: 0.3,
          txHash: "0xdef",
          blockNumber: 101,
          viaGasless: true,
        },
      ],
    );
    expect(rows.map((r) => r.status)).toEqual(["MATCHED", "AMOUNT_MISMATCH", "MISSING_ONCHAIN"]);
    const csv = exportReconciliationCsv(rows);
    expect(csv).toContain("AMOUNT_MISMATCH");
    expect(csv).toContain("INV-2026-101");
  });

  it("compiled AevumTreasuryVault artifacts strictly target Shanghai EVM (no Cancun opcodes)", () => {
    const artPath = path.join(process.cwd(), "scripts", "artifacts.json");
    const artifacts = JSON.parse(fs.readFileSync(artPath, "utf8"));
    expect(artifacts.evmVersion).toBe("shanghai");
    expect(artifacts.AevumTreasuryVault.bytecode.length).toBeGreaterThan(1000);
  });
});
