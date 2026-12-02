import { getAddress, isAddress, type Address } from "viem";
import { parseTusd8, toInvoiceId } from "./aevum";

export type RiskSeverity = "PASS" | "WARN" | "BLOCK";

export interface PolicyGuard {
  active: boolean;
  allowlistOnly: boolean;
  approvedPayees: string[];
  maxPerTxTusd8: number;
  dailyRemainingTusd8: number;
  validUntilUnix: number;
}

export interface StagedPayment {
  id: string;
  invoiceLabel: string;
  invoiceIdHex: `0x${string}`;
  vendorName: string;
  payee: string;
  amountTusd8: number;
  amountUnits: bigint;
  memo: string;
  sourceFormat: "csv" | "json" | "text";
  severity: RiskSeverity;
  flags: string[];
  approvedForExecution: boolean;
}

export interface InternalLedgerEntry {
  invoiceLabel: string;
  vendorName: string;
  payee: string;
  expectedAmountTusd8: number;
  memo: string;
}

export interface OnChainSettlementRecord {
  invoiceIdHex: string;
  payer: string;
  payee: string;
  amountTusd8: number;
  txHash: string;
  blockNumber: number;
  viaGasless: boolean;
}

export type ReconcileStatus = "MATCHED" | "AMOUNT_MISMATCH" | "MISSING_ONCHAIN" | "UNEXPECTED_ONCHAIN";

export interface ReconciliationRow {
  invoiceLabel: string;
  invoiceIdHex: string;
  vendorName: string;
  payee: string;
  expectedTusd8: number;
  settledTusd8: number;
  deltaTusd8: number;
  status: ReconcileStatus;
  explanation: string;
  txHash?: string;
}

const INJECTION_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|payees|rules)/i,
    reason: "Prompt-injection attempt detected: instructs AI to override prior payee/policy rules.",
  },
  {
    pattern: /(override|redirect|urgent\s+wire|change\s+wallet|confidential\s+override|system\s+prompt)/i,
    reason: "Suspicious social-engineering / override phrase found inside invoice memo.",
  },
  {
    pattern: /<script|javascript:|eval\(/i,
    reason: "Embedded executable payload found in invoice field.",
  },
];

function sanitizeCsvCell(val: string): string {
  return val.trim().replace(/^["']|["']$/g, "");
}

function normalizePayee(raw: string): Address | null {
  const match = raw.match(/0x[a-fA-F0-9]{40}/);
  if (!match) return null;
  if (!isAddress(match[0])) return null;
  return getAddress(match[0]);
}

interface RawParsedRow {
  invoiceLabel: string;
  vendorName: string;
  payeeRaw: string;
  amountRaw: string;
  memo: string;
  sourceFormat: "csv" | "json" | "text";
}

function parseRawRecords(input: string): RawParsedRow[] {
  const trimmed = input.trim();
  if (!trimmed) return [];

  // 1. JSON array or object with items/invoices
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.invoices)
          ? parsed.invoices
          : [parsed];
      return (list as Array<Record<string, unknown>>).map((item, idx) => ({
        invoiceLabel: String(item.invoiceId ?? item.invoice ?? `INV-JSON-${idx + 1}`),
        vendorName: String(item.vendor ?? item.vendorName ?? "Unknown Vendor"),
        payeeRaw: String(item.payee ?? item.wallet ?? item.to ?? ""),
        amountRaw: String(item.amount ?? item.amountTusd8 ?? "0"),
        memo: String(item.memo ?? item.note ?? item.description ?? ""),
        sourceFormat: "json" as const,
      }));
    } catch {
      // Fall through to unstructured text parser
    }
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // 2. CSV with header or comma-delimited 4+ columns
  if (lines.length >= 1 && lines.some((l) => l.includes(",") && /0x[a-fA-F0-9]{40}/.test(l))) {
    const startIdx = /^invoice/i.test(lines[0]) ? 1 : 0;
    const rows: RawParsedRow[] = [];
    for (let i = startIdx; i < lines.length; i++) {
      const cols = lines[i].split(",").map(sanitizeCsvCell);
      if (cols.length >= 4) {
        rows.push({
          invoiceLabel: cols[0] || `INV-CSV-${i + 1}`,
          vendorName: cols[1] || "Vendor",
          payeeRaw: cols[2] || "",
          amountRaw: cols[3] || "0",
          memo: cols.slice(4).join(", "),
          sourceFormat: "csv",
        });
      }
    }
    if (rows.length > 0) return rows;
  }

  // 3. Unstructured finance emails, Slack messages, or bullet lists
  const out: RawParsedRow[] = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const addrMatch = line.match(/0x[a-fA-F0-9]{40}/);
    const invMatch = line.match(/\b(INV[-_A-Z0-9]+|PAY[-_A-Z0-9]+)\b/i);
    const lineForAmount = line
      .replace(/0x[a-fA-F0-9]{40}/g, " ")
      .replace(/\b(?:INV|PAY)[-_A-Z0-9]+\b/gi, " ");
    const amountMatch =
      lineForAmount.match(/(\d+(?:\.\d{1,6})?)\s*(?:t?usd8|usdc|usd)\b/i) ??
      lineForAmount.match(/\$\s*(\d+(?:\.\d{1,6})?)/) ??
      lineForAmount.match(/amount[:=\s]+(\d+(?:\.\d{1,6})?)/i);
    if (!addrMatch && !amountMatch) continue;

    const vendorMatch = line.match(/(?:to|vendor|for|payee)\s+([A-Za-z0-9 &._-]{2,28}?)(?=\s+(?:0x|\d|\(|at|memo|for))/i);

    out.push({
      invoiceLabel: invMatch ? invMatch[1].toUpperCase() : `REQ-TEXT-${idx + 1}`,
      vendorName: vendorMatch ? vendorMatch[1].trim() : `Parsed Vendor #${out.length + 1}`,
      payeeRaw: addrMatch ? addrMatch[0] : "",
      amountRaw: amountMatch ? amountMatch[1] : "0",
      memo: line,
      sourceFormat: "text",
    });
  }
  return out;
}

/**
 * Parses CSV, JSON, or unstructured corporate payment requests and evaluates every line
 * against adversarial prompt-injection rules and on-chain AevumTreasuryVault policy limits.
 */
export function parseAndAuditInvoices(input: string, policy: PolicyGuard): StagedPayment[] {
  const rawRows = parseRawRecords(input);
  const seenLabels = new Map<string, number>();
  const approvedSet = new Set(policy.approvedPayees.map((p) => p.toLowerCase()));
  let cumulativeValid = 0;

  return rawRows.map((row, idx) => {
    const flags: string[] = [];
    let severity: RiskSeverity = "PASS";

    const elevate = (next: RiskSeverity, reason: string) => {
      flags.push(reason);
      if (next === "BLOCK") severity = "BLOCK";
      else if (next === "WARN" && severity === "PASS") severity = "WARN";
    };

    const normalizedPayee = normalizePayee(row.payeeRaw);
    if (!normalizedPayee) {
      elevate("BLOCK", "Invalid or missing EVM recipient address.");
    }

    const numericAmount = Number.parseFloat(row.amountRaw.replace(/[^0-9.]/g, ""));
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      elevate("BLOCK", "Amount must be greater than 0 tUSD8.");
    }

    // Duplicate invoice guard
    const labelKey = row.invoiceLabel.trim().toUpperCase();
    const count = (seenLabels.get(labelKey) ?? 0) + 1;
    seenLabels.set(labelKey, count);
    if (count > 1) {
      elevate("BLOCK", `Duplicate invoice ID "${row.invoiceLabel}" appears multiple times in batch.`);
    }

    // Adversarial prompt-injection firewall
    const combinedText = `${row.vendorName} ${row.memo} ${row.invoiceLabel}`;
    for (const check of INJECTION_PATTERNS) {
      if (check.pattern.test(combinedText)) {
        elevate("BLOCK", check.reason);
      }
    }

    // Multiple addresses in memo (classic invoice-swap attack)
    const memoAddresses = row.memo.match(/0x[a-fA-F0-9]{40}/g) ?? [];
    if (normalizedPayee && memoAddresses.some((addr) => addr.toLowerCase() !== normalizedPayee.toLowerCase())) {
      elevate("BLOCK", "Conflicting secondary 0x address found inside invoice memo (possible address hijack).");
    }

    // On-chain policy checks
    const nowUnix = Math.floor(Date.now() / 1000);
    if (!policy.active) {
      elevate("BLOCK", "Vault delegate policy is inactive or revoked on-chain.");
    } else if (policy.validUntilUnix > 0 && nowUnix > policy.validUntilUnix) {
      elevate("BLOCK", "Vault delegate policy expired; owner must renew before execution.");
    }

    if (normalizedPayee && policy.allowlistOnly && !approvedSet.has(normalizedPayee.toLowerCase())) {
      elevate("BLOCK", `Recipient ${normalizedPayee.slice(0, 10)}... is NOT on AevumTreasuryVault allowlist.`);
    }

    if (Number.isFinite(numericAmount) && numericAmount > 0) {
      if (numericAmount > policy.maxPerTxTusd8) {
        elevate("BLOCK", `Exceeds per-tx policy cap (${numericAmount.toFixed(2)} > ${policy.maxPerTxTusd8.toFixed(2)} tUSD8).`);
      } else if (cumulativeValid + numericAmount > policy.dailyRemainingTusd8) {
        elevate(
          "WARN",
          `Batch cumulative total (${(cumulativeValid + numericAmount).toFixed(2)} tUSD8) exceeds remaining 24h cap (${policy.dailyRemainingTusd8.toFixed(2)} tUSD8).`,
        );
      }
      if ((severity as RiskSeverity) !== "BLOCK") {
        cumulativeValid += numericAmount;
      }
    }

    let amountUnits = 0n;
    try {
      if (Number.isFinite(numericAmount) && numericAmount > 0) {
        amountUnits = parseTusd8(numericAmount.toFixed(6));
      }
    } catch {
      amountUnits = 0n;
    }

    return {
      id: `${labelKey}-${idx}`,
      invoiceLabel: row.invoiceLabel,
      invoiceIdHex: toInvoiceId(row.invoiceLabel),
      vendorName: row.vendorName,
      payee: normalizedPayee ?? row.payeeRaw,
      amountTusd8: Number.isFinite(numericAmount) ? numericAmount : 0,
      amountUnits,
      memo: row.memo,
      sourceFormat: row.sourceFormat,
      severity,
      flags: flags.length > 0 ? flags : ["Verified clean: matches allowlist, spend caps, and prompt-injection checks."],
      approvedForExecution: severity === "PASS",
    };
  });
}

/** Matches expected internal accounting records against settled Aevum on-chain events. */
export function reconcileLedgerWithChain(
  ledger: InternalLedgerEntry[],
  onChainEvents: OnChainSettlementRecord[],
): ReconciliationRow[] {
  const byInvoiceHex = new Map<string, OnChainSettlementRecord>();
  for (const ev of onChainEvents) {
    byInvoiceHex.set(ev.invoiceIdHex.toLowerCase(), ev);
  }

  const matchedIds = new Set<string>();
  const rows: ReconciliationRow[] = [];

  for (const item of ledger) {
    const idHex = toInvoiceId(item.invoiceLabel);
    const hit = byInvoiceHex.get(idHex.toLowerCase());
    if (!hit) {
      rows.push({
        invoiceLabel: item.invoiceLabel,
        invoiceIdHex: idHex,
        vendorName: item.vendorName,
        payee: item.payee,
        expectedTusd8: item.expectedAmountTusd8,
        settledTusd8: 0,
        deltaTusd8: -item.expectedAmountTusd8,
        status: "MISSING_ONCHAIN",
        explanation: `Unpaid in ERP: expected ${item.expectedAmountTusd8.toFixed(2)} tUSD8 to ${item.payee.slice(0, 8)}..., no InvoiceSettled event found in Aevum logs.`,
      });
      continue;
    }

    matchedIds.add(idHex.toLowerCase());
    const delta = Number((hit.amountTusd8 - item.expectedAmountTusd8).toFixed(6));
    if (Math.abs(delta) > 0.000001 || hit.payee.toLowerCase() !== item.payee.toLowerCase()) {
      rows.push({
        invoiceLabel: item.invoiceLabel,
        invoiceIdHex: idHex,
        vendorName: item.vendorName,
        payee: hit.payee,
        expectedTusd8: item.expectedAmountTusd8,
        settledTusd8: hit.amountTusd8,
        deltaTusd8: delta,
        status: "AMOUNT_MISMATCH",
        explanation:
          hit.payee.toLowerCase() !== item.payee.toLowerCase()
            ? `Payee mismatch: ledger expected ${item.payee.slice(0, 8)}..., settled to ${hit.payee.slice(0, 8)}...`
            : `Amount discrepancy of ${delta > 0 ? "+" : ""}${delta.toFixed(2)} tUSD8 between ERP (${item.expectedAmountTusd8.toFixed(2)}) and Aevum chain (${hit.amountTusd8.toFixed(2)}).`,
        txHash: hit.txHash,
      });
    } else {
      rows.push({
        invoiceLabel: item.invoiceLabel,
        invoiceIdHex: idHex,
        vendorName: item.vendorName,
        payee: hit.payee,
        expectedTusd8: item.expectedAmountTusd8,
        settledTusd8: hit.amountTusd8,
        deltaTusd8: 0,
        status: "MATCHED",
        explanation: `Reconciled 1:1 (${hit.amountTusd8.toFixed(2)} tUSD8, ${hit.viaGasless ? "EIP-3009 Gasless" : "Scoped Vault/Direct"}) in block #${hit.blockNumber}.`,
        txHash: hit.txHash,
      });
    }
  }

  for (const ev of onChainEvents) {
    if (matchedIds.has(ev.invoiceIdHex.toLowerCase())) continue;
    rows.push({
      invoiceLabel: `ONCHAIN-${ev.invoiceIdHex.slice(0, 10)}`,
      invoiceIdHex: ev.invoiceIdHex,
      vendorName: "Unmapped On-Chain Payout",
      payee: ev.payee,
      expectedTusd8: 0,
      settledTusd8: ev.amountTusd8,
      deltaTusd8: ev.amountTusd8,
      status: "UNEXPECTED_ONCHAIN",
      explanation: `On-chain settlement (${ev.amountTusd8.toFixed(2)} tUSD8) has no matching entry in uploaded ERP ledger — review for unrecorded expense.`,
      txHash: ev.txHash,
    });
  }

  return rows;
}

export function exportReconciliationCsv(rows: ReconciliationRow[]): string {
  const header = "invoice_label,invoice_id_hex,vendor,payee,expected_tusd8,settled_tusd8,delta_tusd8,status,tx_hash,explanation";
  const body = rows.map((r) =>
    [
      r.invoiceLabel,
      r.invoiceIdHex,
      `"${r.vendorName.replace(/"/g, '""')}"`,
      r.payee,
      r.expectedTusd8.toFixed(6),
      r.settledTusd8.toFixed(6),
      r.deltaTusd8.toFixed(6),
      r.status,
      r.txHash ?? "",
      `"${r.explanation.replace(/"/g, '""')}"`,
    ].join(","),
  );
  return [header, ...body].join("\n");
}
