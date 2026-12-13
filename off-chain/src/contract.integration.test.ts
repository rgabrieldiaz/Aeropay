import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { MeshWallet, YaciProvider, type BuiltTx } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  buildPaymentQrPayload,
  buildShippingQrPayload,
  decodeEscrowDatum,
  EscrowContract,
  type EscrowOrderParams,
  hasBundledBlueprint,
} from "./contract.js";
import { resolveNetwork, waitForTx } from "./node.js";
import { launchSettings, ProtocolSettings } from "./settings.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Escrow + Settings on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error(
        "Devnet is live but no bundled blueprint — build the on-chain component first.",
      );
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function signAndSubmit(built: BuiltTx): Promise<string> {
  await built.sign();
  await built.submit();
  return built.txHash;
}

async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

async function createFundedWallet(
  provider: YaciProvider,
  topupAda: string[],
): Promise<{ wallet: MeshWallet; address: string; words: string[] }> {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  for (const ada of topupAda) {
    await provider.addressTopup(address, ada);
  }
  if (topupAda.length > 0) {
    await poll(
      () => provider.fetchAddressUTxOs(address),
      (utxos) => utxos.length >= topupAda.length,
    );
  }
  return { wallet, address, words };
}

(canRun ? describe : describe.skip)("Escrow + Settings on a Yaci devnet", () => {
  it("completes the full 6-step Trust Market flow (Lock -> Ship -> Release)", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);

    const buyer = await createFundedWallet(provider, ["10", "10000"]);
    const agent = await createFundedWallet(provider, ["10", "1000"]);
    const seller = await createFundedWallet(provider, []);

    const network = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: buyer.words,
      },
      provider,
    );

    // Launch ContractsLibrary Settings (pause_protocol = false).
    const launch = await launchSettings({
      provider,
      wallet: buyer.wallet,
      network,
      applyDelay: 0,
    });
    await waitForTx(provider, await signAndSubmit(launch.built));
    const settings = new ProtocolSettings({
      provider,
      wallet: buyer.wallet,
      network,
      deployment: launch.deployment,
    });
    expect(await settings.read()).toEqual({ paused: false, pending: null });

    const buyerContract = new EscrowContract({
      provider,
      network,
      wallet: buyer.wallet,
      settings: settings.ref,
    });
    const agentContract = new EscrowContract({
      provider,
      network,
      wallet: agent.wallet,
      settings: settings.ref,
    });

    const params: EscrowOrderParams = {
      orderId: "ORD-DEVNET-01",
      buyerAddress: buyer.address,
      sellerAddress: seller.address,
      agentAddress: agent.address,
      priceLovelace: 10_000_000n,
      deadline: Date.now() + 3_600_000,
    };

    // 1. Buyer locks 10 ADA in Escrow (QR #1).
    const lockTxHash = await signAndSubmit(await buyerContract.lockOrder(params));
    await waitForTx(provider, lockTxHash);
    const lockedUtxo = await buyerContract.getOrderUtxo(lockTxHash);
    expect(lockedUtxo).toBeDefined();
    expect(decodeEscrowDatum(lockedUtxo!.output.plutusData!).state).toEqual({
      kind: "Locked",
    });

    const qr1 = buildPaymentQrPayload({
      orderId: params.orderId,
      txHash: lockTxHash,
      scriptAddress: buyerContract.getScript().scriptAddress,
      priceLovelace: params.priceLovelace,
      sellerAddress: params.sellerAddress,
    });
    expect(qr1.type).toBe("aeropay-payment-locked");

    // 2. AI Agent certifies shipment and anchors trackingHash on-chain (QR #2).
    const trackingHash = "sha256:dhl-998877-verified";
    const shipTxHash = await signAndSubmit(
      await agentContract.confirmShipment(lockedUtxo!, params, trackingHash),
    );
    await waitForTx(provider, shipTxHash);
    const shippedUtxo = await agentContract.getOrderUtxo(shipTxHash);
    expect(shippedUtxo).toBeDefined();
    expect(decodeEscrowDatum(shippedUtxo!.output.plutusData!).state).toEqual({
      kind: "Shipped",
      trackingHash,
    });

    const qr2 = buildShippingQrPayload({
      orderId: params.orderId,
      txHash: shipTxHash,
      trackingHash,
      trackingCode: "DHL-998877",
      carrier: "DHL",
    });
    expect(qr2.type).toBe("aeropay-shipping-certified");

    // 3. Buyer scans QR #2, confirms delivery, and releases 10 ADA to Seller.
    const releaseTxHash = await signAndSubmit(
      await buyerContract.confirmDelivery(shippedUtxo!, params),
    );
    await waitForTx(provider, releaseTxHash, seller.address);

    const sellerUtxos = await provider.fetchAddressUTxOs(seller.address);
    const sellerLovelace = sellerUtxos.reduce(
      (sum, u) =>
        sum +
        BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"),
      0n,
    );
    expect(sellerLovelace).toBeGreaterThanOrEqual(10_000_000n);
  }, 300_000);
});
