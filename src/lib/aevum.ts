import {
  createPublicClient,
  defineChain,
  formatUnits,
  http,
  keccak256,
  parseAbi,
  parseUnits,
  stringToHex,
  type AbiEvent,
  type Address,
  type GetLogsReturnType,
  type Hex,
  type PublicClient,
} from "viem";

/** QDay Aevum Testnet (Chain ID 44005). Uses Shanghai EVM and <=1,000-block eth_getLogs range. */
export const aevumTestnet = defineChain({
  id: 44005,
  name: "QDay Aevum Testnet",
  nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://rpc-test.qday.info"] },
  },
  blockExplorers: {
    default: { name: "Aevum Explorer", url: "https://explorer-test.qday.info" },
  },
  contracts: {
    multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" },
  },
  testnet: true,
});

export const AEVUM_RPC_URL = "https://rpc-test.qday.info";
export const AEVUM_EXPLORER_URL = "https://explorer-test.qday.info";
export const AEVUM_FAUCET_URL = "https://faucet.qday.info/en";
export const AEVUM_DISCORD_URL = "https://discord.gg/bYPhjmrSfK";
export const TUSD8_ADDRESS: Address = "0x456569838f1d43009A91ebA4263147Afd7233483";
export const QDAY_FAUCET_CONTRACT: Address = "0xE5074CBbd046AFb491EB8692abD6cF7ECCC6dEE5";
export const TUSD8_DECIMALS = 6;
export const MAX_LOG_RANGE = 1000n;

export const erc20Abi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 value) returns (bool)",
  "function transfer(address to, uint256 value) returns (bool)",
]);

export const receiveWithAuthorizationTypes = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export function tusd8Domain(verifyingContract: Address = TUSD8_ADDRESS, chainId = 44005) {
  return { name: "tUSD8", version: "2", chainId, verifyingContract } as const;
}

export function createAevumClient() {
  return createPublicClient({
    chain: aevumTestnet,
    transport: http(AEVUM_RPC_URL, { timeout: 15_000 }),
  });
}

export function toInvoiceId(label: string): Hex {
  return keccak256(stringToHex(label.trim()));
}

export function toMemoHash(memo: string): Hex {
  return keccak256(stringToHex(memo.trim() || "aevumdesk-memo"));
}

export function parseTusd8(amountText: string | number): bigint {
  return parseUnits(String(amountText).trim(), TUSD8_DECIMALS);
}

export function formatTusd8(raw: bigint): string {
  return Number(formatUnits(raw, TUSD8_DECIMALS)).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function explorerTxUrl(hash: string): string {
  return `${AEVUM_EXPLORER_URL}/tx/${hash}`;
}

export function explorerAddressUrl(address: string): string {
  return `${AEVUM_EXPLORER_URL}/address/${address}`;
}

/** Splits eth_getLogs queries into <=1,000-block chunks to satisfy QDay Aevum's RPC constraint. */
export async function getLogsChunked<E extends AbiEvent>(
  client: PublicClient,
  args: {
    address: Address;
    event: E;
    fromBlock: bigint;
    toBlock?: bigint;
    step?: bigint;
    onChunk?: (doneBlocks: bigint, totalBlocks: bigint) => void;
  },
): Promise<GetLogsReturnType<E>> {
  const step = args.step ?? MAX_LOG_RANGE;
  if (step < 1n || step > MAX_LOG_RANGE) {
    throw new Error(`Chunk size must be between 1 and ${MAX_LOG_RANGE}`);
  }
  const end = args.toBlock ?? (await client.getBlockNumber());
  if (args.fromBlock > end) return [] as GetLogsReturnType<E>;

  const total = end - args.fromBlock + 1n;
  const results: unknown[] = [];
  for (let start = args.fromBlock; start <= end; start += step) {
    const stop = start + step - 1n > end ? end : start + step - 1n;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const logs = await client.getLogs({
      address: args.address,
      event: args.event,
      fromBlock: start,
      toBlock: stop,
    } as any);
    results.push(...logs);
    args.onChunk?.(stop - args.fromBlock + 1n, total);
  }
  return results as GetLogsReturnType<E>;
}
