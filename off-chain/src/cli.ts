import { getBundledValidators, hasBundledBlueprint } from "./contract.js";
import {
  type AeropayEnv,
  createEscrowContractFromEnv,
  createWalletFromEnv,
  DEPLOYMENT_FILE,
  loadDeployment,
  loadEnv,
  resolveNetwork,
  saveDeployment,
  topupOnDevnet,
  waitForTx,
  waitUntil,
} from "./node.js";
import { launchSettings } from "./settings.js";

async function printStatus(): Promise<void> {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled.");
    console.log(
      "Build the on-chain component first:  just -f ../on-chain/Justfile build",
    );
    return;
  }

  const { escrow } = getBundledValidators();
  console.log("Bundled on-chain blueprint:");
  console.log(`  escrow (spend): ${escrow.length} hex chars`);
  console.log("");

  const env = loadEnv();
  if (!env.ok) {
    console.log("To submit transactions, set the following (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
    return;
  }

  const deployment = loadDeployment();
  if (deployment === null) {
    console.log("Environment ready. No Settings instance yet; launch one with:");
    console.log("  npx tsx src/cli.ts settings-init");
    return;
  }
  const { contract, settings } = await createEscrowContractFromEnv({
    env: env.env,
    deployment,
  });
  const script = contract.getScript();
  console.log(`Escrow script address (${env.env.network}): ${script.scriptAddress}`);
  console.log(`Escrow script hash: ${script.scriptHash}`);
  try {
    const state = await settings.read();
    console.log(`Settings: pause_protocol = ${state.paused}`);
    if (state.pending) {
      const at = new Date(state.pending.applyAfter).toISOString();
      console.log(`  pending: pause_protocol = ${state.pending.paused} (apply after ${at})`);
    }
  } catch (err) {
    console.log(err instanceof Error ? err.message : String(err));
  }
}

function requireEnv(): AeropayEnv {
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Build on-chain first: " +
        "just -f ../on-chain/Justfile build",
    );
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(
      `Missing required configuration: ${env.missing.join(", ")}. ` +
        "See .env.example.",
    );
  }
  return env.env;
}

async function connect() {
  const env = requireEnv();
  const deployment = loadDeployment();
  if (deployment === null) {
    throw new Error(
      `No Settings instance (${DEPLOYMENT_FILE} missing). Launch one first: ` +
        "npx tsx src/cli.ts settings-init",
    );
  }
  return createEscrowContractFromEnv({ env, deployment });
}

async function settingsInit(applyDelay: number): Promise<void> {
  const env = requireEnv();
  const { wallet, provider } = await createWalletFromEnv(env);

  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) {
    console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);
  }

  const { built, deployment } = await launchSettings({
    provider,
    wallet,
    network: await resolveNetwork(env, provider),
    applyDelay,
  });
  await built.sign();
  await built.submit();
  const { txHash } = built;
  await waitForTx(provider, txHash, address);
  saveDeployment(deployment);

  console.log("Settings launched with pause_protocol = false.");
  console.log(`  tx: ${txHash}`);
  console.log(`  saved to ${DEPLOYMENT_FILE}; escrow orders are bound to it.`);
}

async function setPaused(paused: boolean): Promise<void> {
  const { settings, provider, wallet } = await connect();
  const address = await wallet.getChangeAddress();

  const state = await settings.read();
  if (state.paused === paused && state.pending === null) {
    console.log(`Already pause_protocol = ${paused}; nothing to do.`);
    return;
  }

  let applyAfter: number;
  if (state.pending?.paused === paused) {
    applyAfter = state.pending.applyAfter;
    console.log(`pause_protocol = ${paused} is already proposed; applying it.`);
  } else {
    const proposal = await settings.proposePaused(paused);
    await proposal.built.sign();
    await proposal.built.submit();
    const proposeTx = proposal.built.txHash;
    console.log(`Proposed pause_protocol = ${paused}.`);
    console.log(`  tx: ${proposeTx}`);
    await waitForTx(provider, proposeTx, address);
    applyAfter = proposal.applyAfter;
  }

  console.log(`Waiting until ${new Date(applyAfter).toISOString()} to apply it…`);
  await waitUntil(provider, applyAfter);

  const apply = await settings.apply();
  await apply.sign();
  await apply.submit();
  const applyTx = apply.txHash;
  await waitForTx(provider, applyTx, address);
  console.log(`Applied: pause_protocol = ${paused}.`);
  console.log(`  tx: ${applyTx}`);
}

async function lockOrder(
  orderId: string,
  sellerAddress: string,
  lovelace: string,
): Promise<void> {
  const { contract, wallet, provider } = await connect();
  const buyerAddress = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, buyerAddress, "10000")) {
    console.log(`Funded ${buyerAddress.slice(0, 20)}… from the devnet faucet.`);
  }

  const built = await contract.lockOrder({
    orderId,
    buyerAddress,
    sellerAddress,
    agentAddress: buyerAddress,
    priceLovelace: BigInt(lovelace),
    deadline: Date.now() + 24 * 60 * 60 * 1000,
  });
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, buyerAddress);

  console.log(`Order "${orderId}" locked in Escrow.`);
  console.log(`  tx: ${built.txHash}`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  switch (command) {
    case undefined:
    case "status":
      await printStatus();
      break;
    case "settings-init": {
      const delay = Number(args[0] ?? "0");
      if (!Number.isSafeInteger(delay) || delay < 0) {
        throw new Error("usage: settings-init [applyDelayMs]");
      }
      await settingsInit(delay);
      break;
    }
    case "pause":
      await setPaused(true);
      break;
    case "unpause":
      await setPaused(false);
      break;
    case "lock":
      if (args.length < 3) {
        throw new Error("usage: lock <orderId> <sellerAddress> <lovelace>");
      }
      await lockOrder(args[0]!, args[1]!, args[2]!);
      break;
    default:
      throw new Error(
        `Unknown command "${command}". ` +
          "Use: status | settings-init | pause | unpause | lock",
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
