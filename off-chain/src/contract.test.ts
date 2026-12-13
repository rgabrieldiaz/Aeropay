import { describe, expect, it } from "vitest";

import {
  buildPaymentQrPayload,
  buildShippingQrPayload,
  EscrowContract,
  getBundledValidators,
  hasBundledBlueprint,
  type SettingsRef,
} from "./contract.js";
import { settingsRefFor } from "./settings.js";

const bundled = hasBundledBlueprint();

const SEED_UTXO = {
  txHash: "0000000000000000000000000000000000000000000000000000000000000000",
  outputIndex: 0,
};

function settingsRef(outputIndex: number): SettingsRef {
  return settingsRefFor(
    {
      seedUtxo: { ...SEED_UTXO, outputIndex },
      authKeyHash: "00000000000000000000000000000000000000000000000000000000",
      applyDelay: 0,
    },
    0,
  );
}

function offlineContract(settings: SettingsRef): EscrowContract {
  return new EscrowContract({
    provider: undefined as never,
    wallet: undefined as never,
    network: "preprod",
    settings,
  });
}

describe("Escrow off-chain", () => {
  it.runIf(bundled)("bundles the escrow.spend validator from the blueprint", () => {
    const { escrow } = getBundledValidators();
    expect(escrow.length).toBeGreaterThan(0);
  });

  it.runIf(bundled)(
    "derives script hash and preprod script address from the bundled blueprint",
    () => {
      const script = offlineContract(settingsRef(0)).getScript();
      expect(script.scriptHash).toMatch(/^[0-9a-f]{56}$/);
      expect(script.scriptAddress.startsWith("addr_test")).toBe(true);
    },
  );

  it.runIf(bundled)("binds the escrow address to the Settings instance", () => {
    const a = offlineContract(settingsRef(0)).getScript();
    const b = offlineContract(settingsRef(1)).getScript();
    expect(b.scriptAddress).not.toBe(a.scriptAddress);
    expect(b.scriptHash).not.toBe(a.scriptHash);
  });

  it("builds valid QR #1 and QR #2 payloads", () => {
    const qr1 = buildPaymentQrPayload({
      orderId: "ORD-101",
      txHash: "aa".repeat(32),
      scriptAddress: "addr_test1w...",
      priceLovelace: 10_000_000n,
      sellerAddress: "addr_test1q...",
      network: "preprod",
    });
    expect(qr1.type).toBe("aeropay-payment-locked");
    expect(qr1.priceLovelace).toBe("10000000");

    const qr2 = buildShippingQrPayload({
      orderId: "ORD-101",
      txHash: "bb".repeat(32),
      trackingHash: "hash-proof-123",
      trackingCode: "DHL-998877",
      carrier: "DHL Express",
      network: "preprod",
    });
    expect(qr2.type).toBe("aeropay-shipping-certified");
    expect(qr2.trackingCode).toBe("DHL-998877");
  });
});
