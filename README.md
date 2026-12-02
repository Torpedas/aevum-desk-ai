# AevumDesk AI — Autonomous `tUSD8` Corporate Finance Copilot, Policy Guardrail & Reconciliation Engine

Built for **Aevum Builder Challenge #1** (Track: **Native AI Assistants**) on **QDay Aevum Testnet (Chain ID `44005`)**.

- **Live Web App:** `https://torpedas.github.io/aevum-desk-ai/`
- **Demo Video (< 2 min):** `https://youtu.be/LmyUMpccF5A`
- **Public MIT Repo:** `https://github.com/Torpedas/aevum-desk-ai`

---

## Problem Statement

Corporate finance teams and AI payment agents face three real-world blockers when moving stablecoin treasury operations on-chain:
1. **Unstructured Billing & Prompt Injection:** Payment requests arrive in mixed CSVs, JSON payloads, emails, or Slack messages. Giving an AI agent raw wallet keys exposes treasuries to invoice-memo prompt injection, duplicate invoice replays, or runaway drains.
2. **Gas & Front-Running Friction:** Standard ERC-20 workflows require `tQDAY` gas on every payer wallet, and naive order contracts allow invoice-ID front-running or dust settlement attacks.
3. **Chunked RPC Constraints:** Auditing historical settlements against ERP records breaks on standard `eth_getLogs` calls over QDay Aevum's `1,000`-block log limit and lacks plain-language discrepancy reporting.

---

## Architecture & Security Design

```
  [ CSV / JSON / Email / Slack Requests ]
                   │
                   ▼
  ┌─────────────────────────────────────────┐
  │  AI Payment Extractor & Prompt Firewall │  <── Detects overrides, duplicate IDs,
  │  (src/lib/copilot.ts)                   │      address hijacks & policy violations
  └────────────────┬────────────────────────┘
                   │ Clean Batch Only (PASS)
                   ▼
  ┌─────────────────────────────────────────┐
  │  AevumTreasuryVault.sol (Shanghai EVM)  │  <── Chain 44005 | tUSD8 (6 decimals)
  │  - Scoped Agent Caps (per-tx & 24h)     │      + Keyed by keccak256(payer, invoiceId)
  │  - Allowlist & ValidUntil + Kill Switch │      + expectedAmount dust guard
  │  - EIP-3009 Gasless & Atomic Batch      │      + Bound nonce(vault,payer,payee,id,amt)
  └────────────────┬────────────────────────┘
                   │ InvoiceSettled Events (<=1,000 block chunks)
                   ▼
  ┌─────────────────────────────────────────┐
  │  Chunked On-Chain Reconciliation Engine │  <── Matches Aevum logs vs ERP CSV/JSON
  │  & QuickBooks/Xero CSV Exporter         │      Flags Mismatch / Missing / Unexpected
  └─────────────────────────────────────────┘
```

### Starter Kit Security Upgrades Implemented On-Chain
Based on the **Aevum Starter Kit** (MIT, © 2026 PQA Labs), `AevumTreasuryVault.sol` directly resolves all documented reference limitations:
- **Anti-Front-Running Settlement Keys:** Keyed by `keccak256(abi.encode(payer, invoiceId))` so third parties cannot preemptively claim invoice IDs.
- **Anti-Dust Amount Verification:** Requires `amount == expectedAmount` (`AmountMismatch` revert prevents `0.000001 tUSD8` griefing).
- **Tightly-Bound EIP-3009 Nonces:** `authorizationNonce(payer, payee, invoiceId, amount)` prevents relayer recipient or amount tampering.
- **Scoped Delegate Policies:** Owner configures `maxPerTx`, rolling `dailyLimit` (24h window), `validUntil`, `allowlistOnly` (`approvedPayees`), and 1-tx `revokeAgentPolicy`.
- **Treasury Withdrawal & Rescue:** Owner-only `withdrawTreasury` and `rescueERC20` ensure funds are never stranded.
- **Strict Shanghai Bytecode:** Compiled with Solidity `0.8.24` (`evmVersion: "shanghai"`) and verified with `scripts/check-shanghai.mjs` (`0` Cancun/Prague opcodes).

---

## Network & Contract Registry (QDay Aevum Testnet)

| Component | Value |
|---|---|
| **Network** | QDay Aevum Testnet (`Chain ID 44005`) |
| **RPC (HTTPS)** | `https://rpc-test.qday.info` (Type-0 `legacy` txs, `<= 1,000` block `eth_getLogs`) |
| **Explorer** | `https://explorer-test.qday.info` |
| **tUSD8 Stablecoin** | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) (6 decimals, EIP-3009) |
| **AevumTreasuryVault** | [`0x3f9b779dfcf0a893a6920fdb54ff95b4ee571bc7`](https://explorer-test.qday.info/address/0x3f9b779dfcf0a893a6920fdb54ff95b4ee571bc7) (Deploy block `4677442`, Shanghai EVM) |

### Live Verified On-Chain Execution Proofs (`deployment-proof.json`)
- **Contract Deploy:** [`0x04bf4fd80b13b854533c346880ca2533b490001a427c81ffb42a57eccbb0a824`](https://explorer-test.qday.info/tx/0x04bf4fd80b13b854533c346880ca2533b490001a427c81ffb42a57eccbb0a824)
- **Scoped AI Policy (`maxPerTx=2.0`, `daily=5.0 tUSD8`):** [`0x46245de2487380f830af0a6c6a817a0bcd6c0c090f99d83493f90156f97dcf4d`](https://explorer-test.qday.info/tx/0x46245de2487380f830af0a6c6a817a0bcd6c0c090f99d83493f90156f97dcf4d)
- **Fund Vault Reserve (`2.00 tUSD8`):** [`0x488f182c7ca7e10f9db721aafac983ef8473cfabe93cab33fadcd7f06b570587`](https://explorer-test.qday.info/tx/0x488f182c7ca7e10f9db721aafac983ef8473cfabe93cab33fadcd7f06b570587)
- **Atomic Agent Batch Payout (`INV-2026-101` + `INV-2026-102`):** [`0x1f2c1a4f24b0bc3bc5fdd19070174b976ee1d165b161326e5b1b9a09cb0549d5`](https://explorer-test.qday.info/tx/0x1f2c1a4f24b0bc3bc5fdd19070174b976ee1d165b161326e5b1b9a09cb0549d5)
- **Gasless EIP-3009 Settlement (`INV-2026-103`):** [`0x99001bba7947aec00a0b0a2299bbc79c34925555581546cdc9de9986538e42db`](https://explorer-test.qday.info/tx/0x99001bba7947aec00a0b0a2299bbc79c34925555581546cdc9de9986538e42db)
- **Direct Settlement (`INV-2026-104`):** [`0x4d698c959a05cead646ea5f837e04c87839553f7c16c6ff3cefcefa73b3fa41a`](https://explorer-test.qday.info/tx/0x4d698c959a05cead646ea5f837e04c87839553f7c16c6ff3cefcefa73b3fa41a)

---

## Local Verification & Deployment

### Prerequisites
- Node.js `>= 22` and npm

### Reproduce Locally
```bash
git clone https://github.com/Torpedas/aevum-desk-ai.git
cd aevum-desk-ai
npm install
npm run verify      # Compiles Shanghai contracts, runs opcode scan, typecheck, Vitest, and Vite build
npm run dev         # Starts local web studio on http://localhost:5173
```

### Deploy & Prove End-to-End Flows on Aevum Testnet (`44005`)
```bash
cp .env.example .env
# Fund AEVUM_PRIVATE_KEY via QDay Discord (/faucet <address>) with tQDAY + tUSD8
npm run deploy:aevum
```
This script deploys `AevumTreasuryVault`, registers allowlisted vendors, configures scoped AI delegate limits, funds `tUSD8` vault reserves, executes atomic `batchSettleAgent`, signs and relays an EIP-3009 `settleGasless` transaction, executes `settleDirect`, and saves all verified hashes to `deployment-proof.json`.

---

## Licenses & Attributions
- **AevumDesk AI:** MIT License ([LICENSE](LICENSE)) — Copyright (c) 2026 Maxim Polyakov (Torpedas).
- **Third-Party Credits:** Uses QDay Aevum network constants, `MockUSD8`, chunked log pattern, and Shanghai opcode verification pattern from [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) (MIT License, Copyright (c) 2026 PQA Labs). Full notices in [NOTICE.md](NOTICE.md).
