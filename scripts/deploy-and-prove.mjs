import fs from "node:fs";
import path from "node:path";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  formatEther,
  formatUnits,
  http,
  keccak256,
  parseAbi,
  parseSignature,
  parseUnits,
  stringToHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

function loadEnv() {
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
}

loadEnv();

const aevum = defineChain({
  id: 44005,
  name: "QDay Aevum Testnet",
  nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc-test.qday.info"] } },
  blockExplorers: { default: { name: "Aevum Explorer", url: "https://explorer-test.qday.info" } },
  testnet: true,
});

const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function approve(address spender, uint256 value) returns (bool)",
  "function transfer(address to, uint256 value) returns (bool)",
]);

async function main() {
  const pk = process.env.AEVUM_PRIVATE_KEY;
  if (!pk) throw new Error("Missing AEVUM_PRIVATE_KEY in .env");
  const account = privateKeyToAccount(pk.startsWith("0x") ? pk : `0x${pk}`);
  const rpcUrl = process.env.AEVUM_RPC_URL || "https://rpc-test.qday.info";

  const publicClient = createPublicClient({ chain: aevum, transport: http(rpcUrl) });
  const walletClient = createWalletClient({ account, chain: aevum, transport: http(rpcUrl) });

  const qdayBal = await publicClient.getBalance({ address: account.address });
  const tusd8Bal = await publicClient.readContract({
    address: TUSD8,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [account.address],
  });

  console.log(`Deployer address: ${account.address}`);
  console.log(`tQDAY balance: ${formatEther(qdayBal)}`);
  console.log(`tUSD8 balance: ${formatUnits(tusd8Bal, 6)}`);

  if (qdayBal < parseUnits("0.05", 18) || tusd8Bal < parseUnits("1.0", 6)) {
    console.error(
      `\nINSUFFICIENT TESTNET FUNDS. Claim 1 tQDAY + 5 tUSD8 via QDay Discord #faucet: /faucet ${account.address}`,
    );
    process.exit(2);
  }

  const artifacts = JSON.parse(fs.readFileSync(path.join(process.cwd(), "scripts", "artifacts.json"), "utf8"));
  const vaultArt = artifacts.AevumTreasuryVault;
  const gasPrice = await publicClient.getGasPrice();

  console.log("1/6 Deploying AevumTreasuryVault (Shanghai EVM, Legacy TX)...");
  const deployHash = await walletClient.deployContract({
    abi: vaultArt.abi,
    bytecode: vaultArt.bytecode,
    args: [TUSD8, account.address],
    type: "legacy",
    gasPrice,
  });
  const deployReceipt = await publicClient.waitForTransactionReceipt({ hash: deployHash });
  const vaultAddress = deployReceipt.contractAddress;
  if (!vaultAddress) throw new Error("Missing contractAddress from deploy receipt");
  console.log(`Deployed AevumTreasuryVault at ${vaultAddress} (block ${deployReceipt.blockNumber}, tx ${deployHash})`);

  const vendors = [
    "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
    "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
  ];

  console.log("2/6 Configuring allowlist & scoped AI agent policy (maxPerTx=2.0 tUSD8, daily=5.0 tUSD8)...");
  for (const vendor of vendors) {
    const h = await walletClient.writeContract({
      address: vaultAddress,
      abi: vaultArt.abi,
      functionName: "setPayeeStatus",
      args: [vendor, true],
      type: "legacy",
      gasPrice,
    });
    await publicClient.waitForTransactionReceipt({ hash: h });
  }
  const validUntil = BigInt(Math.floor(Date.now() / 1000) + 7 * 86400);
  const policyHash = await walletClient.writeContract({
    address: vaultAddress,
    abi: vaultArt.abi,
    functionName: "configureAgentPolicy",
    args: [account.address, parseUnits("2.0", 6), parseUnits("5.0", 6), validUntil, true],
    type: "legacy",
    gasPrice,
  });
  await publicClient.waitForTransactionReceipt({ hash: policyHash });

  console.log("3/6 Approving & funding vault with 2.00 tUSD8...");
  const approveHash = await walletClient.writeContract({
    address: TUSD8,
    abi: erc20Abi,
    functionName: "approve",
    args: [vaultAddress, parseUnits("3.0", 6)],
    type: "legacy",
    gasPrice,
  });
  await publicClient.waitForTransactionReceipt({ hash: approveHash });

  const fundHash = await walletClient.writeContract({
    address: vaultAddress,
    abi: vaultArt.abi,
    functionName: "fundVault",
    args: [parseUnits("2.0", 6)],
    type: "legacy",
    gasPrice,
  });
  await publicClient.waitForTransactionReceipt({ hash: fundHash });

  console.log("4/6 Executing atomic batchSettleAgent (INV-2026-101 & INV-2026-102)...");
  const batchHash = await walletClient.writeContract({
    address: vaultAddress,
    abi: vaultArt.abi,
    functionName: "batchSettleAgent",
    args: [
      [
        {
          invoiceId: keccak256(stringToHex("INV-2026-101")),
          payee: vendors[0],
          amount: parseUnits("0.45", 6),
          expectedAmount: parseUnits("0.45", 6),
          memoHash: keccak256(stringToHex("December validator RPC hosting")),
        },
        {
          invoiceId: keccak256(stringToHex("INV-2026-102")),
          payee: vendors[1],
          amount: parseUnits("0.35", 6),
          expectedAmount: parseUnits("0.35", 6),
          memoHash: keccak256(stringToHex("Product UI sprint #4 milestone")),
        },
      ],
    ],
    type: "legacy",
    gasPrice,
  });
  await publicClient.waitForTransactionReceipt({ hash: batchHash });

  console.log("5/6 Signing & relaying EIP-3009 Gasless ReceiveWithAuthorization (INV-2026-103)...");
  const inv3 = keccak256(stringToHex("INV-2026-103"));
  const amt3 = parseUnits("0.50", 6);
  const memo3 = keccak256(stringToHex("Shanghai EVM security review"));
  const nonce3 = await publicClient.readContract({
    address: vaultAddress,
    abi: vaultArt.abi,
    functionName: "authorizationNonce",
    args: [account.address, vendors[2], inv3, amt3],
  });
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const sig = await account.signTypedData({
    domain: { name: "tUSD8", version: "2", chainId: 44005, verifyingContract: TUSD8 },
    types: {
      ReceiveWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "ReceiveWithAuthorization",
    message: {
      from: account.address,
      to: vaultAddress,
      value: amt3,
      validAfter: 0n,
      validBefore,
      nonce: nonce3,
    },
  });
  const { v, r, s } = parseSignature(sig);
  const gaslessHash = await walletClient.writeContract({
    address: vaultAddress,
    abi: vaultArt.abi,
    functionName: "settleGasless",
    args: [inv3, account.address, vendors[2], amt3, amt3, 0n, validBefore, memo3, Number(v), r, s],
    type: "legacy",
    gasPrice,
  });
  await publicClient.waitForTransactionReceipt({ hash: gaslessHash });

  console.log("6/6 Executing direct settlement INV-2026-104 (0.40 tUSD8)...");
  const directHash = await walletClient.writeContract({
    address: vaultAddress,
    abi: vaultArt.abi,
    functionName: "settleDirect",
    args: [
      keccak256(stringToHex("INV-2026-104")),
      vendors[0],
      parseUnits("0.40", 6),
      parseUnits("0.40", 6),
      keccak256(stringToHex("Direct payer settlement proof")),
    ],
    type: "legacy",
    gasPrice,
  });
  await publicClient.waitForTransactionReceipt({ hash: directHash });

  const proof = {
    network: "QDay Aevum Testnet",
    chainId: 44005,
    rpcUrl,
    explorerUrl: "https://explorer-test.qday.info",
    evmVersion: "shanghai",
    tusd8Address: TUSD8,
    deployerAddress: account.address,
    vaultAddress,
    deployBlock: Number(deployReceipt.blockNumber),
    deployTxHash: deployHash,
    policyTxHash: policyHash,
    fundTxHash: fundHash,
    batchAgentTxHash: batchHash,
    gaslessEip3009TxHash: gaslessHash,
    directSettleTxHash: directHash,
    verifiedAt: new Date().toISOString(),
  };

  fs.writeFileSync(path.join(process.cwd(), "deployment-proof.json"), JSON.stringify(proof, null, 2));
  fs.writeFileSync(
    path.join(process.cwd(), "src", "generated", "deployment.ts"),
    `// Verified live deployment proof on QDay Aevum Testnet (Chain 44005)\nexport const LIVE_DEPLOYMENT = ${JSON.stringify(proof, null, 2)} as const;\n`,
  );
  console.log("\nALL LIVE AEVUM TESTNET PROOFS COMPLETED:", JSON.stringify(proof, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
