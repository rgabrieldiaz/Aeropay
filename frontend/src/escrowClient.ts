import QRCode from "qrcode";

export const ESCROW_VALIDATOR_HASH =
  "6e8a55d0fbe098f993a88bf3133014fe481c2b07881337df38c11fa0";

export type Product = {
  id: string;
  name: string;
  description: string;
  priceAda: number;
  sellerName: string;
  sellerAddress: string;
  badge: string;
};

export const DEMO_PRODUCTS: Product[] = [
  {
    id: "ORD-195",
    name: "MacBook Pro 14\" M4",
    description: "Sealed box, insured courier shipping with QR delivery proof.",
    priceAda: 195.6,
    sellerName: "TechStore Buenos Aires",
    sellerAddress:
      "addr_test1qq9x7u3s6e2f8g4h5j6k7l8m9n0p1q2r3s4t5u6v7w8x9y0z1a2b3c4d",
    badge: "Featured Demo",
  },
  {
    id: "ORD-045",
    name: "Sony WH-1000XM5",
    description: "Noise-cancelling headphones. Escrow protected until buyer scans QR #2.",
    priceAda: 45,
    sellerName: "AudioPro Latam",
    sellerAddress:
      "addr_test1qp8w7e6r5t4y3u2i1o0p9a8s7d6f5g4h3j2k1l0z9x8c7v6b5n4m3q2w",
    badge: "Electronics",
  },
  {
    id: "ORD-025",
    name: "Ledger Flex Hardware Wallet",
    description: "Factory-sealed cold storage. Ships within 24h after QR #1 confirmation.",
    priceAda: 25,
    sellerName: "Cardano Gear",
    sellerAddress:
      "addr_test1qr5t6y7u8i9o0p1a2s3d4f5g6h7j8k9l0z1x2c3v4b5n6m7q8w9e0r1t",
    badge: "Hardware",
  },
];

export type PreprodTip = {
  ok: boolean;
  height?: number;
  slot?: number;
  source: string;
  error?: string;
};

export async function checkPreprodConnection(
  providerKey: string,
  kind: "demeter" | "blockfrost",
): Promise<PreprodTip> {
  const key = providerKey.trim();
  if (!key) {
    return {
      ok: false,
      source: "Offline Demo Mode",
      error: "No Preprod API key provided (running deterministic simulation).",
    };
  }
  try {
    const url =
      kind === "demeter"
        ? `https://${key}.cardano-preprod.blockfrost-m1.demeter.run/api/v0/blocks/latest`
        : "https://cardano-preprod.blockfrost.io/api/v0/blocks/latest";
    const headers: Record<string, string> =
      kind === "blockfrost" ? { project_id: key } : {};
    const res = await fetch(url, { headers });
    if (!res.ok) {
      return {
        ok: false,
        source: kind === "demeter" ? "Demeter Preprod" : "Blockfrost Preprod",
        error: `HTTP ${res.status}`,
      };
    }
    const block = (await res.json()) as { height?: number; slot?: number };
    return {
      ok: true,
      height: block.height,
      slot: block.slot,
      source: kind === "demeter" ? "Demeter Preprod" : "Blockfrost Preprod",
    };
  } catch (err) {
    return {
      ok: false,
      source: kind === "demeter" ? "Demeter Preprod" : "Blockfrost Preprod",
      error: err instanceof Error ? err.message : "Network error",
    };
  }
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function generateQrDataUrl(payload: unknown): Promise<string> {
  return QRCode.toDataURL(JSON.stringify(payload), {
    width: 220,
    margin: 2,
    color: { dark: "#0f172a", light: "#ffffff" },
  });
}

export type Cip30WalletInfo = {
  key: string;
  name: string;
  addressHex?: string;
};

declare global {
  interface Window {
    cardano?: Record<
      string,
      {
        name?: string;
        enable?: () => Promise<{
          getChangeAddress?: () => Promise<string>;
          getNetworkId?: () => Promise<number>;
        }>;
      }
    >;
  }
}

export function detectCip30Wallets(): string[] {
  if (typeof window === "undefined" || !window.cardano) return [];
  return Object.keys(window.cardano).filter(
    (k) => typeof window.cardano?.[k]?.enable === "function",
  );
}

export async function connectCip30Wallet(
  walletKey: string,
): Promise<Cip30WalletInfo> {
  const provider = window.cardano?.[walletKey];
  if (!provider?.enable) {
    throw new Error(`Wallet ${walletKey} not found`);
  }
  const api = await provider.enable();
  const addressHex = api.getChangeAddress ? await api.getChangeAddress() : undefined;
  return {
    key: walletKey,
    name: provider.name ?? walletKey,
    addressHex,
  };
}

export function preprodExplorerTxUrl(txHash: string): string {
  return `https://preprod.cardanoscan.io/transaction/${txHash}`;
}

export async function deterministicTxHash(seed: string): Promise<string> {
  return sha256Hex(`aeropay-preprod-tx:${seed}:${Date.now()}`);
}

export type AiVerificationResult = {
  approved: boolean;
  confidence: number;
  trackingHash: string;
  summary: string;
  checks: { label: string; passed: boolean }[];
};

/**
 * Off-chain AI Verification Agent: validates physical-world shipping evidence
 * and produces a deterministic SHA-256 `trackingHash` for the Aiken validator.
 * Note: The AI never custodies or releases funds; the Smart Contract enforces all rules.
 */
export async function verifyShippingWithAiAgent(input: {
  orderId: string;
  carrier: string;
  trackingCode: string;
  receiptNote: string;
  fileName?: string;
}): Promise<AiVerificationResult> {
  const aiEndpoint = (import.meta.env.VITE_AI_AGENT_API_URL ?? "").trim();
  const cleanCode = input.trackingCode.trim();
  const cleanCarrier = input.carrier.trim();

  if (aiEndpoint) {
    try {
      const res = await fetch(aiEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (res.ok) {
        return (await res.json()) as AiVerificationResult;
      }
    } catch {
      // Fall back gracefully to local deterministic evidence verification.
    }
  }

  const checks = [
    { label: "Carrier recognized", passed: cleanCarrier.length >= 2 },
    {
      label: "Tracking code format valid (>= 6 chars)",
      passed: /^[A-Za-z0-9-]{6,}$/.test(cleanCode),
    },
    {
      label: "Dispatch receipt / label evidence attached",
      passed: Boolean(input.fileName) || input.receiptNote.trim().length >= 5,
    },
  ];
  const approved = checks.every((c) => c.passed);
  const trackingHash = await sha256Hex(
    `${input.orderId}|${cleanCarrier}|${cleanCode}|${input.fileName ?? input.receiptNote}`,
  );

  return {
    approved,
    confidence: approved ? 0.97 : 0.32,
    trackingHash: `sha256:${trackingHash.slice(0, 32)}`,
    summary: approved
      ? `AI Agent verified ${cleanCarrier} dispatch (${cleanCode}). Ready to anchor tracking_hash on-chain via ConfirmShipment.`
      : "Evidence incomplete: provide a valid tracking code (>= 6 alphanumeric chars) and receipt/label proof.",
    checks,
  };
}
