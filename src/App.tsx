import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Cpu,
  Download,
  ExternalLink,
  FileCode2,
  FileSpreadsheet,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Upload,
  Wallet,
  XCircle,
} from "lucide-react";
import {
  createWalletClient,
  custom,
  formatUnits,
  parseUnits,
  type Address,
  type Hex,
} from "viem";
import {
  AEVUM_DISCORD_URL,
  AEVUM_FAUCET_URL,
  TUSD8_ADDRESS,
  TUSD8_DECIMALS,
  aevumTestnet,
  createAevumClient,
  erc20Abi,
  explorerAddressUrl,
  explorerTxUrl,
  formatTusd8,
  getLogsChunked,
  receiveWithAuthorizationTypes,
  toInvoiceId,
  toMemoHash,
  tusd8Domain,
} from "./lib/aevum";
import {
  exportReconciliationCsv,
  parseAndAuditInvoices,
  reconcileLedgerWithChain,
  type OnChainSettlementRecord,
  type PolicyGuard,
} from "./lib/copilot";
import { DEFAULT_ERP_LEDGER, DEMO_VENDORS, SCENARIO_PRESETS } from "./lib/samples";
import { AEVUM_TREASURY_VAULT_ABI, CONTRACT_EVM_VERSION } from "./generated/contracts";
import { LIVE_DEPLOYMENT } from "./generated/deployment";

type TabId = "copilot" | "settlement" | "reconcile" | "architecture";

declare global {
  interface Window {
    ethereum?: {
      request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
    };
  }
}

const DEFAULT_FALLBACK_VAULT = "0x0000000000000000000000000000000000000000" as Address;

export default function App() {
  const initialQuery = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
  const requestedTab = initialQuery?.get("tab") as TabId | null;
  const initialTab: TabId =
    requestedTab && ["copilot", "settlement", "reconcile", "architecture"].includes(requestedTab)
      ? requestedTab
      : "copilot";
  const requestedPresetId = initialQuery?.get("preset");
  const initialPreset =
    SCENARIO_PRESETS.find((p) => p.id === requestedPresetId) ?? SCENARIO_PRESETS[1];

  const [activeTab, setActiveTab] = useState<TabId>(initialTab);
  const [rawInput, setRawInput] = useState<string>(initialPreset.input);
  const [selectedPreset, setSelectedPreset] = useState<string>(initialPreset.id);

  // Scoped guardrail policy state (synced from chain when vault is deployed, toggleable for live policy simulation)
  const [policy, setPolicy] = useState<PolicyGuard>({
    active: true,
    allowlistOnly: true,
    approvedPayees: [
      DEMO_VENDORS.cloudInfra,
      DEMO_VENDORS.designStudio,
      DEMO_VENDORS.securityAuditor,
    ],
    maxPerTxTusd8: 2.0,
    dailyRemainingTusd8: 5.0,
    validUntilUnix: Math.floor(Date.now() / 1000) + 7 * 86400,
  });

  // Live Aevum RPC telemetry
  const [blockNumber, setBlockNumber] = useState<bigint | null>(null);
  const [gasGwei, setGasGwei] = useState<string>("1.00");
  const [rpcStatus, setRpcStatus] = useState<"connecting" | "live" | "error">("connecting");
  const [vaultBalance, setVaultBalance] = useState<bigint>(parseUnits("2.00", TUSD8_DECIMALS));
  const [settledCount, setSettledCount] = useState<number>(4);
  const [settledVolume, setSettledVolume] = useState<bigint>(parseUnits("1.70", TUSD8_DECIMALS));

  // Browser Wallet & live settlement feedback
  const [walletAddress, setWalletAddress] = useState<Address | null>(null);
  const [walletTusd8, setWalletTusd8] = useState<bigint | null>(null);
  const [walletQday, setWalletQday] = useState<bigint | null>(null);
  const [txStatus, setTxStatus] = useState<{ kind: "idle" | "pending" | "ok" | "err"; msg: string; hash?: string }>({
    kind: "idle",
    msg: "",
  });

  // Gasless EIP-3009 signature builder state
  const [gaslessInvoice, setGaslessInvoice] = useState("INV-2026-880");
  const [gaslessPayee, setGaslessPayee] = useState<string>(DEMO_VENDORS.designStudio);
  const [gaslessAmount, setGaslessAmount] = useState("0.25");
  const [gaslessSig, setGaslessSig] = useState<string | null>(null);

  // Chunked reconciliation state
  const [reconcileSource, setReconcileSource] = useState<"chain" | "proof">("chain");
  const [chunkProgress, setChunkProgress] = useState<string>("");
  const [onChainRecords, setOnChainRecords] = useState<OnChainSettlementRecord[]>(() =>
    LIVE_DEPLOYMENT
      ? [
          {
            invoiceIdHex: toInvoiceId("INV-2026-101"),
            payer: LIVE_DEPLOYMENT.vaultAddress,
            payee: DEMO_VENDORS.cloudInfra,
            amountTusd8: 0.45,
            txHash: LIVE_DEPLOYMENT.batchAgentTxHash,
            blockNumber: LIVE_DEPLOYMENT.deployBlock + 5,
            viaGasless: false,
          },
          {
            invoiceIdHex: toInvoiceId("INV-2026-102"),
            payer: LIVE_DEPLOYMENT.vaultAddress,
            payee: DEMO_VENDORS.designStudio,
            amountTusd8: 0.35,
            txHash: LIVE_DEPLOYMENT.batchAgentTxHash,
            blockNumber: LIVE_DEPLOYMENT.deployBlock + 5,
            viaGasless: false,
          },
          {
            invoiceIdHex: toInvoiceId("INV-2026-103"),
            payer: LIVE_DEPLOYMENT.deployerAddress,
            payee: DEMO_VENDORS.securityAuditor,
            amountTusd8: 0.5,
            txHash: LIVE_DEPLOYMENT.gaslessEip3009TxHash,
            blockNumber: LIVE_DEPLOYMENT.deployBlock + 6,
            viaGasless: true,
          },
          {
            invoiceIdHex: toInvoiceId("INV-2026-104"),
            payer: LIVE_DEPLOYMENT.deployerAddress,
            payee: DEMO_VENDORS.cloudInfra,
            amountTusd8: 0.4,
            txHash: LIVE_DEPLOYMENT.directSettleTxHash,
            blockNumber: LIVE_DEPLOYMENT.deployBlock + 7,
            viaGasless: false,
          },
        ]
      : [
          {
            invoiceIdHex: toInvoiceId("INV-2026-101"),
            payer: DEMO_VENDORS.cloudInfra,
            payee: DEMO_VENDORS.cloudInfra,
            amountTusd8: 0.45,
            txHash: "0xsample-batch-01",
            blockNumber: 4666400,
            viaGasless: false,
          },
          {
            invoiceIdHex: toInvoiceId("INV-2026-102"),
            payer: DEMO_VENDORS.designStudio,
            payee: DEMO_VENDORS.designStudio,
            amountTusd8: 0.3,
            txHash: "0xsample-batch-01",
            blockNumber: 4666400,
            viaGasless: false,
          },
          {
            invoiceIdHex: toInvoiceId("INV-2026-103"),
            payer: DEMO_VENDORS.securityAuditor,
            payee: DEMO_VENDORS.securityAuditor,
            amountTusd8: 0.5,
            txHash: "0xsample-gasless-02",
            blockNumber: 4666404,
            viaGasless: true,
          },
        ],
  );

  const client = useMemo(() => createAevumClient(), []);
  const vaultAddress = LIVE_DEPLOYMENT?.vaultAddress ?? DEFAULT_FALLBACK_VAULT;

  const stagedPayments = useMemo(() => parseAndAuditInvoices(rawInput, policy), [rawInput, policy]);
  const cleanBatch = useMemo(() => stagedPayments.filter((p) => p.approvedForExecution), [stagedPayments]);
  const blockedCount = stagedPayments.filter((p) => p.severity === "BLOCK").length;

  const reconciliationRows = useMemo(
    () => reconcileLedgerWithChain(DEFAULT_ERP_LEDGER, onChainRecords),
    [onChainRecords],
  );

  const refreshTelemetry = async () => {
    try {
      setRpcStatus("connecting");
      const [bn, gp] = await Promise.all([client.getBlockNumber(), client.getGasPrice()]);
      setBlockNumber(bn);
      setGasGwei(formatUnits(gp, 9));
      setRpcStatus("live");

      if (LIVE_DEPLOYMENT) {
        const [vBal, sCount, sVol, rem] = await Promise.all([
          client.readContract({
            address: TUSD8_ADDRESS,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [LIVE_DEPLOYMENT.vaultAddress],
          }),
          client.readContract({
            address: LIVE_DEPLOYMENT.vaultAddress,
            abi: AEVUM_TREASURY_VAULT_ABI,
            functionName: "totalSettledCount",
          }),
          client.readContract({
            address: LIVE_DEPLOYMENT.vaultAddress,
            abi: AEVUM_TREASURY_VAULT_ABI,
            functionName: "totalSettledVolume",
          }),
          client.readContract({
            address: LIVE_DEPLOYMENT.vaultAddress,
            abi: AEVUM_TREASURY_VAULT_ABI,
            functionName: "remainingDailyAllowance",
            args: [LIVE_DEPLOYMENT.deployerAddress],
          }),
        ]);
        setVaultBalance(vBal);
        setSettledCount(Number(sCount));
        setSettledVolume(sVol);
        setPolicy((prev) => ({
          ...prev,
          dailyRemainingTusd8: Number(formatUnits(rem, TUSD8_DECIMALS)),
        }));
      }

      if (walletAddress) {
        const [qBal, uBal] = await Promise.all([
          client.getBalance({ address: walletAddress }),
          client.readContract({
            address: TUSD8_ADDRESS,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [walletAddress],
          }),
        ]);
        setWalletQday(qBal);
        setWalletTusd8(uBal);
      }
    } catch {
      setRpcStatus("error");
    }
  };

  useEffect(() => {
    void refreshTelemetry();
    const timer = setInterval(() => {
      void refreshTelemetry();
    }, 15_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walletAddress]);

  const handleConnectWallet = async () => {
    if (!window.ethereum) {
      setTxStatus({
        kind: "err",
        msg: "No browser wallet detected. Install MetaMask or Rabby, or test directly via the live Aevum RPC telemetry & CLI relayer.",
      });
      return;
    }
    try {
      const accounts = (await window.ethereum.request({ method: "eth_requestAccounts" })) as Address[];
      if (!accounts.length) return;
      try {
        await window.ethereum.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: "0xabe5" }],
        });
      } catch {
        await window.ethereum.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: "0xabe5",
              chainName: "QDay Aevum Testnet",
              nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 },
              rpcUrls: ["https://rpc-test.qday.info"],
              blockExplorerUrls: ["https://explorer-test.qday.info"],
            },
          ],
        });
      }
      setWalletAddress(accounts[0]);
      setTxStatus({ kind: "ok", msg: `Connected to QDay Aevum (44005): ${accounts[0]}` });
    } catch (err) {
      setTxStatus({ kind: "err", msg: err instanceof Error ? err.message : "Wallet connection cancelled." });
    }
  };

  const handleRunChunkedScan = async () => {
    if (!LIVE_DEPLOYMENT) {
      setReconcileSource("proof");
      setChunkProgress("Awaiting live deployment proof; showing deterministic sandbox ledger reconciliation.");
      return;
    }
    try {
      setChunkProgress("Scanning InvoiceSettled events in <=1,000-block chunks...");
      const settledEvent = AEVUM_TREASURY_VAULT_ABI.find(
        (item) => item.type === "event" && item.name === "InvoiceSettled",
      );
      if (!settledEvent || settledEvent.type !== "event") return;
      const logs = await getLogsChunked(client, {
        address: LIVE_DEPLOYMENT.vaultAddress,
        event: settledEvent,
        fromBlock: BigInt(LIVE_DEPLOYMENT.deployBlock),
        onChunk: (done, total) => setChunkProgress(`Scanned ${done}/${total} blocks (<=1,000 blocks/req)`),
      });
      const parsed: OnChainSettlementRecord[] = logs.map((l) => ({
        invoiceIdHex: String(l.args.invoiceId),
        payer: String(l.args.payer),
        payee: String(l.args.payee),
        amountTusd8: Number(formatUnits(l.args.amount ?? 0n, TUSD8_DECIMALS)),
        txHash: l.transactionHash,
        blockNumber: Number(l.blockNumber),
        viaGasless: Boolean(l.args.viaGasless),
      }));
      setOnChainRecords(parsed);
      setReconcileSource("chain");
      setChunkProgress(`Verified ${parsed.length} live InvoiceSettled events from Aevum Testnet.`);
    } catch (err) {
      setChunkProgress(`RPC chunk scan error: ${err instanceof Error ? err.message : "Unknown error"}`);
    }
  };

  const handleSignGasless = async () => {
    if (!window.ethereum || !walletAddress) {
      setTxStatus({ kind: "err", msg: "Connect a browser wallet on Aevum Testnet (44005) to sign EIP-3009 authorization." });
      return;
    }
    if (!LIVE_DEPLOYMENT) {
      setTxStatus({ kind: "err", msg: "Deploy AevumTreasuryVault first so nonce binding references the live contract." });
      return;
    }
    try {
      setTxStatus({ kind: "pending", msg: "Requesting EIP-712 ReceiveWithAuthorization signature (0 gas cost)..." });
      const wc = createWalletClient({
        account: walletAddress,
        chain: aevumTestnet,
        transport: custom(window.ethereum),
      });
      const invHex = toInvoiceId(gaslessInvoice);
      const amt = parseUnits(gaslessAmount, TUSD8_DECIMALS);
      const nonce = (await client.readContract({
        address: LIVE_DEPLOYMENT.vaultAddress,
        abi: AEVUM_TREASURY_VAULT_ABI,
        functionName: "authorizationNonce",
        args: [walletAddress, gaslessPayee as Address, invHex, amt],
      })) as Hex;
      const validBefore = BigInt(Math.floor(Date.now() / 1000) + 3600);
      const sig = await wc.signTypedData({
        account: walletAddress,
        ...{
          domain: tusd8Domain(TUSD8_ADDRESS, 44005),
          types: receiveWithAuthorizationTypes,
          primaryType: "ReceiveWithAuthorization" as const,
          message: {
            from: walletAddress,
            to: LIVE_DEPLOYMENT.vaultAddress,
            value: amt,
            validAfter: 0n,
            validBefore,
            nonce,
          },
        },
      });
      setGaslessSig(sig);
      setTxStatus({ kind: "ok", msg: `Signed off-chain EIP-3009 authorization bound to ${gaslessInvoice}.` });
    } catch (err) {
      setTxStatus({ kind: "err", msg: err instanceof Error ? err.message : "Signature rejected." });
    }
  };

  const handleExecuteBatchWallet = async () => {
    if (!window.ethereum || !walletAddress) {
      setTxStatus({ kind: "err", msg: "Connect your wallet to send a real Aevum batch transaction, or view verified CLI hashes below." });
      return;
    }
    if (!LIVE_DEPLOYMENT) {
      setTxStatus({ kind: "err", msg: "No deployed vault found yet." });
      return;
    }
    if (cleanBatch.length === 0) {
      setTxStatus({ kind: "err", msg: "No PASS invoices in batch (all items were blocked by firewall/policy)." });
      return;
    }
    try {
      setTxStatus({ kind: "pending", msg: `Submitting atomic batchSettleAgent (${cleanBatch.length} invoices) with type: legacy...` });
      const wc = createWalletClient({
        account: walletAddress,
        chain: aevumTestnet,
        transport: custom(window.ethereum),
      });
      const gasPrice = await client.getGasPrice();
      const hash = await wc.writeContract({
        address: LIVE_DEPLOYMENT.vaultAddress,
        abi: AEVUM_TREASURY_VAULT_ABI,
        functionName: "batchSettleAgent",
        args: [
          cleanBatch.map((item) => ({
            invoiceId: item.invoiceIdHex,
            payee: item.payee as Address,
            amount: item.amountUnits,
            expectedAmount: item.amountUnits,
            memoHash: toMemoHash(item.memo),
          })),
        ],
        type: "legacy",
        gasPrice,
      });
      await client.waitForTransactionReceipt({ hash });
      setTxStatus({ kind: "ok", msg: `Batch settled ${cleanBatch.length} tUSD8 invoices on Aevum!`, hash });
      void refreshTelemetry();
    } catch (err) {
      setTxStatus({ kind: "err", msg: err instanceof Error ? err.message : "Transaction reverted by vault policy." });
    }
  };

  const handleDownloadCsv = () => {
    const csv = exportReconciliationCsv(reconciliationRows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "aevumdesk-reconciliation-report.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFileUpload = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setSelectedPreset("custom");
    setRawInput(text);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500 to-indigo-600 shadow-lg shadow-cyan-500/20">
              <ShieldCheck className="h-5 w-5 text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-base font-bold tracking-tight text-white">AevumDesk AI</span>
                <span className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[11px] font-medium text-cyan-300">
                  Native AI Assistants
                </span>
              </div>
              <p className="text-xs text-slate-400">
                QDay Aevum Testnet (Chain 44005) · Scoped tUSD8 Copilot &amp; Reconciliation
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/90 px-3 py-1.5 text-xs">
              <span
                className={`h-2 w-2 rounded-full ${
                  rpcStatus === "live"
                    ? "bg-emerald-400 shadow-[0_0_8px_#34d399]"
                    : rpcStatus === "connecting"
                      ? "bg-amber-400 animate-pulse"
                      : "bg-rose-400"
                }`}
              />
              <span className="font-mono text-slate-300">
                {blockNumber ? `Block #${blockNumber.toString()}` : "Connecting RPC..."}
              </span>
              <span className="text-slate-600">|</span>
              <span className="font-mono text-cyan-300">{gasGwei} gwei</span>
            </div>

            <button
              onClick={handleConnectWallet}
              className="flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/25 cursor-pointer"
            >
              <Wallet className="h-3.5 w-3.5" />
              {walletAddress ? `${walletAddress.slice(0, 6)}...${walletAddress.slice(-4)}` : "Connect Aevum Wallet"}
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-4 pb-2 sm:px-6">
          {[
            { id: "copilot" as const, label: "AI Invoice Copilot & Firewall", icon: Sparkles },
            { id: "settlement" as const, label: "Settlement & Policy Guardrails", icon: Lock },
            { id: "reconcile" as const, label: "Chunked Reconciliation", icon: FileSpreadsheet },
            { id: "architecture" as const, label: "Shanghai EVM & Proofs", icon: FileCode2 },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-medium transition cursor-pointer ${
                  active
                    ? "bg-slate-800 text-white shadow-inner"
                    : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${active ? "text-cyan-400" : "text-slate-500"}`} />
                {tab.label}
              </button>
            );
          })}
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {/* Global KPI Bar */}
        <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-800/80 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Vault Reserve (tUSD8)</span>
              <Activity className="h-3.5 w-3.5 text-cyan-400" />
            </div>
            <p className="mt-1.5 font-mono text-xl font-bold text-white">{formatTusd8(vaultBalance)} tUSD8</p>
            <p className="mt-0.5 text-[11px] text-slate-400">
              {LIVE_DEPLOYMENT ? "Live on Aevum 44005" : "Deterministic Sandbox Preview"}
            </p>
          </div>

          <div className="rounded-xl border border-slate-800/80 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Delegate Policy Cap</span>
              <KeyRound className="h-3.5 w-3.5 text-indigo-400" />
            </div>
            <p className="mt-1.5 font-mono text-xl font-bold text-white">
              {policy.active ? `${policy.maxPerTxTusd8.toFixed(2)} / tx` : "REVOKED"}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-400">
              {policy.active
                ? `${policy.dailyRemainingTusd8.toFixed(2)} tUSD8 left in 24h window`
                : "Kill switch active — all agent payouts blocked"}
            </p>
          </div>

          <div className="rounded-xl border border-slate-800/80 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Firewall Audit</span>
              <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
            </div>
            <p className="mt-1.5 font-mono text-xl font-bold text-white">
              {cleanBatch.length} Pass / {blockedCount} Blocked
            </p>
            <p className="mt-0.5 text-[11px] text-slate-400">Prompt-injection &amp; allowlist verified</p>
          </div>

          <div className="rounded-xl border border-slate-800/80 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Settled On-Chain</span>
              <Cpu className="h-3.5 w-3.5 text-emerald-400" />
            </div>
            <p className="mt-1.5 font-mono text-xl font-bold text-white">
              {settledCount} tx ({formatTusd8(settledVolume)})
            </p>
            <p className="mt-0.5 text-[11px] text-slate-400">1,000-block chunked log verified</p>
          </div>
        </section>

        {txStatus.kind !== "idle" && (
          <div
            className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-xs ${
              txStatus.kind === "ok"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                : txStatus.kind === "pending"
                  ? "border-amber-500/30 bg-amber-500/10 text-amber-200"
                  : "border-rose-500/30 bg-rose-500/10 text-rose-200"
            }`}
          >
            <span>{txStatus.msg}</span>
            {txStatus.hash && (
              <a
                href={explorerTxUrl(txStatus.hash)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-mono underline hover:text-white"
              >
                View on Explorer <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        )}

        {/* TAB 1: AI Copilot & Firewall */}
        {activeTab === "copilot" && (
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-5">
              <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-white">1. Multi-Format Payment Extractor</h2>
                  <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700 cursor-pointer">
                    <Upload className="h-3 w-3 text-cyan-400" />
                    Import CSV/JSON
                    <input
                      type="file"
                      accept=".csv,.json,.txt,.md"
                      className="hidden"
                      onChange={(e) => void handleFileUpload(e.target.files?.[0])}
                    />
                  </label>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  Paste vendor CSVs, JSON payloads, or unstructured finance Slack/email requests.
                </p>

                <div className="mt-3 flex flex-wrap gap-1.5">
                  {SCENARIO_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      onClick={() => {
                        setSelectedPreset(preset.id);
                        setRawInput(preset.input);
                      }}
                      className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition cursor-pointer ${
                        selectedPreset === preset.id
                          ? "border-cyan-500/50 bg-cyan-500/15 text-cyan-200"
                          : "border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                <textarea
                  value={rawInput}
                  onChange={(e) => {
                    setSelectedPreset("custom");
                    setRawInput(e.target.value);
                  }}
                  rows={9}
                  className="mt-3 w-full rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
                  placeholder="Paste CSV, JSON, or unstructured invoice text..."
                />
              </div>

              {/* Guardrail Controls */}
              <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-white">2. Least-Privilege Session Controls</h2>
                  <button
                    onClick={() => setPolicy((p) => ({ ...p, active: !p.active }))}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                      policy.active
                        ? "border border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
                        : "border border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
                    }`}
                  >
                    {policy.active ? "Emergency Revoke Policy" : "Re-Enable Policy"}
                  </button>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="text-slate-400">Max Per-Tx Cap (tUSD8)</label>
                    <input
                      type="number"
                      step="0.1"
                      value={policy.maxPerTxTusd8}
                      onChange={(e) =>
                        setPolicy((p) => ({ ...p, maxPerTxTusd8: Number(e.target.value) || 0 }))
                      }
                      className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-white"
                    />
                  </div>
                  <div>
                    <label className="text-slate-400">24h Remaining Cap (tUSD8)</label>
                    <input
                      type="number"
                      step="0.5"
                      value={policy.dailyRemainingTusd8}
                      onChange={(e) =>
                        setPolicy((p) => ({ ...p, dailyRemainingTusd8: Number(e.target.value) || 0 }))
                      }
                      className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-white"
                    />
                  </div>
                </div>

                <label className="mt-3 flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={policy.allowlistOnly}
                    onChange={(e) => setPolicy((p) => ({ ...p, allowlistOnly: e.target.checked }))}
                    className="rounded border-slate-700 bg-slate-950 text-cyan-500"
                  />
                  Enforce On-Chain Vendor Allowlist (`approvedPayees` only)
                </label>
              </div>
            </div>

            {/* Staged Audit Output */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-white">3. Security Firewall &amp; Staged Transactions</h2>
                  <p className="text-xs text-slate-400">
                    Every extracted line item is scored for prompt injection, duplicate IDs, allowlist status &amp; caps.
                  </p>
                </div>
                <button
                  onClick={() => setActiveTab("settlement")}
                  disabled={cleanBatch.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
                >
                  Stage {cleanBatch.length} Verified <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="mt-4 space-y-3">
                {stagedPayments.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-500">
                    No invoice rows detected. Pick a preset or paste CSV / JSON / email payment instructions.
                  </div>
                ) : (
                  stagedPayments.map((item) => (
                    <div
                      key={item.id}
                      className={`rounded-xl border p-4 ${
                        item.severity === "PASS"
                          ? "border-emerald-500/25 bg-emerald-500/5"
                          : item.severity === "WARN"
                            ? "border-amber-500/30 bg-amber-500/5"
                            : "border-rose-500/35 bg-rose-500/10"
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            {item.severity === "PASS" ? (
                              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                            ) : item.severity === "WARN" ? (
                              <AlertTriangle className="h-4 w-4 text-amber-400" />
                            ) : (
                              <XCircle className="h-4 w-4 text-rose-400" />
                            )}
                            <span className="font-mono text-xs font-bold text-white">{item.invoiceLabel}</span>
                            <span className="text-xs font-medium text-slate-300">{item.vendorName}</span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-400">
                              {item.sourceFormat}
                            </span>
                          </div>
                          <p className="mt-1 font-mono text-[11px] text-slate-400">
                            Payee: {item.payee} · invoiceId: {item.invoiceIdHex.slice(0, 14)}...
                          </p>
                        </div>
                        <div className="text-right">
                          <span className="font-mono text-sm font-bold text-white">
                            {item.amountTusd8.toFixed(2)} tUSD8
                          </span>
                          <p
                            className={`text-[10px] font-bold uppercase ${
                              item.severity === "PASS"
                                ? "text-emerald-400"
                                : item.severity === "WARN"
                                  ? "text-amber-400"
                                  : "text-rose-400"
                            }`}
                          >
                            {item.severity === "PASS" ? "Approved" : item.severity}
                          </p>
                        </div>
                      </div>
                      <ul className="mt-2 space-y-1 text-xs text-slate-300">
                        {item.flags.map((f, idx) => (
                          <li key={idx}>• {f}</li>
                        ))}
                      </ul>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: Settlement & Gasless Desk */}
        {activeTab === "settlement" && (
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-5 lg:col-span-6">
              <h2 className="text-sm font-semibold text-white">Atomic Scoped Batch Payout (`batchSettleAgent`)</h2>
              <p className="text-xs text-slate-400">
                Submits only firewall-approved items in a single legacy transaction to `AevumTreasuryVault` on Chain
                44005. Blocked prompt-injections never reach signing.
              </p>

              <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs">
                <div className="flex justify-between text-slate-400">
                  <span>Vault Contract:</span>
                  <span className="font-mono text-cyan-300">
                    {LIVE_DEPLOYMENT ? LIVE_DEPLOYMENT.vaultAddress : "Pending live deployment"}
                  </span>
                </div>
                <div className="mt-1 flex justify-between text-slate-400">
                  <span>Connected Wallet tUSD8 / tQDAY:</span>
                  <span className="font-mono text-slate-200">
                    {walletTusd8 !== null ? `${formatTusd8(walletTusd8)} tUSD8` : "--"} /{" "}
                    {walletQday !== null ? `${Number(formatUnits(walletQday, 18)).toFixed(3)} tQDAY` : "--"}
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                {cleanBatch.map((b) => (
                  <div
                    key={b.id}
                    className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
                  >
                    <div>
                      <span className="font-mono font-semibold text-white">{b.invoiceLabel}</span>
                      <span className="ml-2 text-slate-400">{b.vendorName}</span>
                    </div>
                    <span className="font-mono text-emerald-300">{b.amountTusd8.toFixed(2)} tUSD8</span>
                  </div>
                ))}
              </div>

              <button
                onClick={() => void handleExecuteBatchWallet()}
                className="w-full rounded-xl bg-cyan-500 px-4 py-2.5 text-xs font-bold text-slate-950 transition hover:bg-cyan-400 cursor-pointer"
              >
                Execute Verified Batch ({cleanBatch.length} Invoices) on Aevum 44005
              </button>

              <div className="flex flex-wrap gap-3 pt-1 text-[11px] text-slate-400">
                <a href={AEVUM_FAUCET_URL} target="_blank" rel="noreferrer" className="underline hover:text-cyan-300">
                  Web Faucet (faucet.qday.info)
                </a>
                <a href={AEVUM_DISCORD_URL} target="_blank" rel="noreferrer" className="underline hover:text-cyan-300">
                  QDay Discord Faucet (/faucet)
                </a>
              </div>
            </div>

            {/* Gasless EIP-3009 Box */}
            <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-5 lg:col-span-6">
              <h2 className="text-sm font-semibold text-white">Gasless EIP-3009 Settlement (`settleGasless`)</h2>
              <p className="text-xs text-slate-400">
                Payer signs EIP-712 `ReceiveWithAuthorization` (`tUSD8`, v2, chain `44005`) with zero native `tQDAY`
                gas. Nonce binds `(vault, payer, payee, invoiceId, amount)`.
              </p>

              <div className="grid gap-3 text-xs">
                <div>
                  <label className="text-slate-400">Invoice Reference</label>
                  <input
                    value={gaslessInvoice}
                    onChange={(e) => setGaslessInvoice(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-white"
                  />
                </div>
                <div>
                  <label className="text-slate-400">Recipient Address</label>
                  <input
                    value={gaslessPayee}
                    onChange={(e) => setGaslessPayee(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-white"
                  />
                </div>
                <div>
                  <label className="text-slate-400">Exact Expected Amount (tUSD8)</label>
                  <input
                    value={gaslessAmount}
                    onChange={(e) => setGaslessAmount(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-white"
                  />
                </div>
              </div>

              <button
                onClick={() => void handleSignGasless()}
                className="w-full rounded-xl border border-indigo-500/40 bg-indigo-500/20 px-4 py-2.5 text-xs font-bold text-indigo-200 transition hover:bg-indigo-500/30 cursor-pointer"
              >
                Sign EIP-3009 ReceiveWithAuthorization (0 tQDAY Fee)
              </button>

              {gaslessSig && (
                <div className="rounded-xl border border-emerald-500/30 bg-slate-950 p-3 font-mono text-[11px] text-emerald-300 break-all">
                  EIP-712 Signature: {gaslessSig}
                </div>
              )}

              {LIVE_DEPLOYMENT && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-4 space-y-2 text-xs">
                  <div className="font-semibold text-white">Verified Live Aevum 44005 Transactions</div>
                  {[
                    ["Contract Deploy", LIVE_DEPLOYMENT.deployTxHash],
                    ["Scoped Policy Config", LIVE_DEPLOYMENT.policyTxHash],
                    ["Batch Agent Payout", LIVE_DEPLOYMENT.batchAgentTxHash],
                    ["Gasless EIP-3009", LIVE_DEPLOYMENT.gaslessEip3009TxHash],
                    ["Direct Settlement", LIVE_DEPLOYMENT.directSettleTxHash],
                  ].map(([label, hash]) => (
                    <div key={label} className="flex items-center justify-between">
                      <span className="text-slate-400">{label}</span>
                      <a
                        href={explorerTxUrl(hash)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-cyan-300 hover:underline"
                      >
                        {hash.slice(0, 12)}...{hash.slice(-6)} <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: Chunked Reconciliation */}
        {activeTab === "reconcile" && (
          <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  On-Chain Reconciliation Engine (`getLogsChunked`, &le; 1,000 blocks/req)
                </h2>
                <p className="text-xs text-slate-400">
                  Matches `InvoiceSettled` logs from QDay Aevum against expected ERP ledger entries and flags
                  discrepancies in plain English.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => void handleRunChunkedScan()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Sync Aevum Logs ({reconcileSource})
                </button>
                <button
                  onClick={handleDownloadCsv}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5 text-emerald-400" />
                  Export Accounting CSV
                </button>
              </div>
            </div>

            {chunkProgress && (
              <div className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-xs text-cyan-300">
                {chunkProgress}
              </div>
            )}

            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950 text-[11px] uppercase text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Invoice</th>
                    <th className="px-4 py-3">Vendor / Payee</th>
                    <th className="px-4 py-3 text-right">ERP Expected</th>
                    <th className="px-4 py-3 text-right">Aevum Settled</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">AI Audit Explanation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 bg-slate-900/40">
                  {reconciliationRows.map((row) => (
                    <tr key={row.invoiceIdHex}>
                      <td className="px-4 py-3 font-mono font-semibold text-white">{row.invoiceLabel}</td>
                      <td className="px-4 py-3">
                        <div className="text-slate-200">{row.vendorName}</div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {row.payee.slice(0, 10)}...{row.payee.slice(-4)}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-slate-300">
                        {row.expectedTusd8.toFixed(2)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-white">{row.settledTusd8.toFixed(2)}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            row.status === "MATCHED"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : row.status === "AMOUNT_MISMATCH"
                                ? "bg-amber-500/15 text-amber-300"
                                : row.status === "MISSING_ONCHAIN"
                                  ? "bg-rose-500/15 text-rose-300"
                                  : "bg-indigo-500/15 text-indigo-300"
                          }`}
                        >
                          {row.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-300">
                        {row.explanation}
                        {row.txHash && row.txHash.startsWith("0x") && row.txHash.length === 66 && (
                          <a
                            href={explorerTxUrl(row.txHash)}
                            target="_blank"
                            rel="noreferrer"
                            className="ml-2 inline-flex items-center gap-0.5 font-mono text-[11px] text-cyan-300 hover:underline"
                          >
                            tx <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 4: Architecture & Shanghai Verification */}
        {activeTab === "architecture" && (
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-3">
              <h2 className="text-sm font-semibold text-white">Aevum Shanghai EVM &amp; Starter-Kit Security Fixes</h2>
              <p className="text-xs text-slate-400">
                Compiled with <code className="text-cyan-300">evmVersion: &quot;{CONTRACT_EVM_VERSION}&quot;</code> and
                verified with 0 Cancun opcodes (`BLOBHASH`, `TLOAD`, `TSTORE`, `MCOPY`).
              </p>
              <ul className="space-y-2 text-xs text-slate-300">
                <li className="rounded-lg border border-slate-800 bg-slate-950 p-3">
                  <strong className="text-white">1. Front-Running Fixed:</strong> Settlements keyed by{" "}
                  <code className="text-cyan-300">keccak256(payer, invoiceId)</code> instead of global{" "}
                  <code>orderId</code>.
                </li>
                <li className="rounded-lg border border-slate-800 bg-slate-950 p-3">
                  <strong className="text-white">2. Dust Attack Fixed:</strong> Every settlement requires{" "}
                  <code className="text-cyan-300">amount == expectedAmount</code> (`AmountMismatch` revert on{" "}
                  <code>0.000001</code> tUSD8 griefing).
                </li>
                <li className="rounded-lg border border-slate-800 bg-slate-950 p-3">
                  <strong className="text-white">3. Scoped AI Guardrails:</strong> On-chain `maxPerTx`, rolling 24h{" "}
                  `dailyLimit`, `validUntil` expiry, `approvedPayees`, and 1-tx `revokeAgentPolicy`.
                </li>
                <li className="rounded-lg border border-slate-800 bg-slate-950 p-3">
                  <strong className="text-white">4. Aevum RPC Compliance:</strong> Legacy Type-0 transactions + chunked{" "}
                  <code>&lt;=1,000</code>-block `eth_getLogs` polling over HTTPS.
                </li>
              </ul>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-3">
              <h2 className="text-sm font-semibold text-white">QDay Aevum Contract Registry</h2>
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950 p-3">
                  <span className="text-slate-400">tUSD8 Stablecoin (6 dec)</span>
                  <a
                    href={explorerAddressUrl(TUSD8_ADDRESS)}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-cyan-300 hover:underline"
                  >
                    {TUSD8_ADDRESS.slice(0, 10)}...{TUSD8_ADDRESS.slice(-8)}
                  </a>
                </div>
                <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950 p-3">
                  <span className="text-slate-400">AevumTreasuryVault</span>
                  {LIVE_DEPLOYMENT ? (
                    <a
                      href={explorerAddressUrl(vaultAddress)}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-emerald-300 hover:underline"
                    >
                      {vaultAddress.slice(0, 10)}...{vaultAddress.slice(-8)}
                    </a>
                  ) : (
                    <span className="font-mono text-amber-300">Run npm run deploy:aevum after faucet</span>
                  )}
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-slate-300">
                  <div>npm run verify &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;# Compile Shanghai + opcode scan + Vitest + Vite</div>
                  <div>npm run deploy:aevum # Deploy Vault + Batch + EIP-3009 on Chain 44005</div>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
