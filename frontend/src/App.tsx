import { useEffect, useState } from "react";
import {
  type AiVerificationResult,
  checkPreprodConnection,
  type Cip30WalletInfo,
  connectCip30Wallet,
  DEMO_PRODUCTS,
  deterministicTxHash,
  detectCip30Wallets,
  ESCROW_VALIDATOR_HASH,
  generateQrDataUrl,
  preprodExplorerTxUrl,
  type PreprodTip,
  type Product,
  verifyShippingWithAiAgent,
} from "./escrowClient.ts";

type OrderStage = "select" | "locked" | "shipped" | "released" | "refunded";

export default function App() {
  const initialKey =
    import.meta.env.VITE_DEMETER_API_KEY ||
    import.meta.env.VITE_BLOCKFROST_API_KEY ||
    "";
  const initialKind: "demeter" | "blockfrost" = import.meta.env
    .VITE_BLOCKFROST_API_KEY
    ? "blockfrost"
    : "demeter";

  const [providerKind, setProviderKind] = useState<"demeter" | "blockfrost">(
    initialKind,
  );
  const [providerKey, setProviderKey] = useState<string>(initialKey);
  const [tip, setTip] = useState<PreprodTip>({
    ok: false,
    source: "Offline Demo Mode",
  });

  const [wallets, setWallets] = useState<string[]>([]);
  const [connectedWallet, setConnectedWallet] = useState<Cip30WalletInfo | null>(
    null,
  );
  const [walletError, setWalletError] = useState<string>("");

  const [selectedProduct, setSelectedProduct] = useState<Product>(
    DEMO_PRODUCTS[0]!,
  );
  const [stage, setStage] = useState<OrderStage>("select");
  const [busy, setBusy] = useState<boolean>(false);

  const [lockTxHash, setLockTxHash] = useState<string>("");
  const [qr1Url, setQr1Url] = useState<string>("");

  const [carrier, setCarrier] = useState<string>("DHL Express");
  const [trackingCode, setTrackingCode] = useState<string>("DHL-998877-AR");
  const [receiptNote, setReceiptNote] = useState<string>(
    "Courier drop-off receipt #4419 — 1.4kg package sealed",
  );
  const [receiptFileName, setReceiptFileName] = useState<string>("");
  const [aiResult, setAiResult] = useState<AiVerificationResult | null>(null);

  const [shipTxHash, setShipTxHash] = useState<string>("");
  const [qr2Url, setQr2Url] = useState<string>("");
  const [finalTxHash, setFinalTxHash] = useState<string>("");

  useEffect(() => {
    setWallets(detectCip30Wallets());
    void checkPreprodConnection(providerKey, providerKind).then(setTip);
  }, []);

  async function handleCheckPreprod() {
    const res = await checkPreprodConnection(providerKey, providerKind);
    setTip(res);
  }

  async function handleConnectWallet(key: string) {
    setWalletError("");
    try {
      const info = await connectCip30Wallet(key);
      setConnectedWallet(info);
    } catch (err) {
      setWalletError(err instanceof Error ? err.message : "Wallet error");
    }
  }

  async function handleLockEscrow() {
    setBusy(true);
    try {
      const tx = await deterministicTxHash(`lock:${selectedProduct.id}`);
      const payload = {
        type: "aeropay-payment-locked",
        version: 1,
        orderId: selectedProduct.id,
        txHash: tx,
        validatorHash: ESCROW_VALIDATOR_HASH,
        priceAda: selectedProduct.priceAda,
        sellerAddress: selectedProduct.sellerAddress,
        network: "preprod",
      };
      const qr = await generateQrDataUrl(payload);
      setLockTxHash(tx);
      setQr1Url(qr);
      setStage("locked");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyAndShip() {
    setBusy(true);
    try {
      const result = await verifyShippingWithAiAgent({
        orderId: selectedProduct.id,
        carrier,
        trackingCode,
        receiptNote,
        fileName: receiptFileName || undefined,
      });
      setAiResult(result);
      if (!result.approved) return;

      const tx = await deterministicTxHash(
        `ship:${selectedProduct.id}:${result.trackingHash}`,
      );
      const qr = await generateQrDataUrl({
        type: "aeropay-shipping-certified",
        version: 1,
        orderId: selectedProduct.id,
        txHash: tx,
        trackingHash: result.trackingHash,
        trackingCode,
        carrier,
        network: "preprod",
      });
      setShipTxHash(tx);
      setQr2Url(qr);
      setStage("shipped");
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmDelivery() {
    setBusy(true);
    try {
      const tx = await deterministicTxHash(`release:${selectedProduct.id}`);
      setFinalTxHash(tx);
      setStage("released");
    } finally {
      setBusy(false);
    }
  }

  async function handleRefund() {
    setBusy(true);
    try {
      const tx = await deterministicTxHash(`refund:${selectedProduct.id}`);
      setFinalTxHash(tx);
      setStage("refunded");
    } finally {
      setBusy(false);
    }
  }

  function handleReset() {
    setStage("select");
    setLockTxHash("");
    setQr1Url("");
    setAiResult(null);
    setShipTxHash("");
    setQr2Url("");
    setFinalTxHash("");
  }

  const stepIndex =
    stage === "select"
      ? 1
      : stage === "locked"
        ? 2
        : stage === "shipped"
          ? 4
          : 6;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">A</div>
          <div>
            <div className="brand-title">aeropay — Cardano Trust Market</div>
            <div className="brand-sub">
              Non-custodial Aiken Escrow + ContractsLibrary Settings + AI Shipping Proof
            </div>
          </div>
        </div>

        <div className="badge-row">
          <span className="pill">Network: Preprod</span>
          <span className={`pill ${tip.ok ? "ok" : ""}`}>
            {tip.ok ? `Live Preprod (Block #${tip.height})` : tip.source}
          </span>
          {connectedWallet ? (
            <span className="pill dark">Wallet: {connectedWallet.name}</span>
          ) : wallets.length > 0 ? (
            wallets.map((w) => (
              <button
                key={w}
                className="btn btn-outline"
                onClick={() => void handleConnectWallet(w)}
              >
                Connect {w}
              </button>
            ))
          ) : (
            <span className="pill dark">Interactive Demo Signer</span>
          )}
        </div>
      </header>

      <section className="provider-bar">
        <strong style={{ fontSize: 13 }}>Preprod Provider Key:</strong>
        <select
          value={providerKind}
          onChange={(e) =>
            setProviderKind(e.target.value as "demeter" | "blockfrost")
          }
        >
          <option value="demeter">Demeter (Blockfrost-compatible)</option>
          <option value="blockfrost">Blockfrost Preprod</option>
        </select>
        <input
          type="password"
          placeholder="Paste Preprod DEMETER_API_KEY or BLOCKFROST_API_KEY (optional for demo)"
          value={providerKey}
          onChange={(e) => setProviderKey(e.target.value)}
        />
        <button className="btn btn-outline" onClick={() => void handleCheckPreprod()}>
          Verify Preprod
        </button>
      </section>
      {walletError && (
        <p className="muted" style={{ color: "#b91c1c" }}>
          {walletError}
        </p>
      )}

      <div className="stepper">
        <div className={`step-chip ${stepIndex > 1 ? "done" : "active"}`}>
          1. Buyer Locks ADA
        </div>
        <div
          className={`step-chip ${
            stepIndex === 2 ? "active" : stepIndex > 2 ? "done" : ""
          }`}
        >
          2–3. QR #1 Escrow Proof
        </div>
        <div
          className={`step-chip ${
            stepIndex === 2 ? "active" : stepIndex > 2 ? "done" : ""
          }`}
        >
          4–5. AI Verifies Dispatch + QR #2
        </div>
        <div
          className={`step-chip ${
            stepIndex === 4 ? "active" : stepIndex >= 6 ? "done" : ""
          }`}
        >
          6. Buyer Confirms & Releases
        </div>
      </div>

      <main className="grid">
        <section className="card">
          <h2>1. Marketplace Checkout (Buyer)</h2>
          <p className="muted">
            Funds go directly into the Aiken <code>escrow</code> script—never to
            an AI agent wallet. Escrow Hash:{" "}
            <span className="mono">{ESCROW_VALIDATOR_HASH}</span>
          </p>

          <div className="product-list">
            {DEMO_PRODUCTS.map((p) => (
              <div
                key={p.id}
                className={`product-item ${
                  selectedProduct.id === p.id ? "selected" : ""
                }`}
                onClick={() => stage === "select" && setSelectedProduct(p)}
              >
                <div>
                  <div style={{ fontWeight: 700 }}>{p.name}</div>
                  <div className="muted">{p.description}</div>
                  <div className="muted" style={{ marginTop: 4 }}>
                    Seller: <strong>{p.sellerName}</strong>
                  </div>
                </div>
                <div style={{ textAlign: "right", minWidth: 100 }}>
                  <div style={{ fontSize: 18, fontWeight: 800 }}>
                    {p.priceAda} ADA
                  </div>
                  <span className="pill">{p.badge}</span>
                </div>
              </div>
            ))}
          </div>

          <div className="divider" />

          {stage === "select" && (
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void handleLockEscrow()}
            >
              {busy
                ? "Locking ADA in Escrow..."
                : `Lock ${selectedProduct.priceAda} ADA in Aiken Escrow`}
            </button>
          )}

          {stage === "locked" && (
            <div>
              <h2>4–5. Seller Dispatch & AI Verification Agent</h2>
              <p className="muted">
                Seller confirms QR #1 and submits physical dispatch proof. The AI
                Agent validates the evidence and anchors <code>tracking_hash</code>{" "}
                on-chain (<code>ConfirmShipment</code>).
              </p>

              <div className="field">
                <label>Courier / Carrier</label>
                <select value={carrier} onChange={(e) => setCarrier(e.target.value)}>
                  <option value="DHL Express">DHL Express</option>
                  <option value="FedEx Priority">FedEx Priority</option>
                  <option value="Correo Argentino">Correo Argentino</option>
                </select>
              </div>
              <div className="field">
                <label>Tracking Number</label>
                <input
                  value={trackingCode}
                  onChange={(e) => setTrackingCode(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Shipping Label / Receipt Note</label>
                <input
                  value={receiptNote}
                  onChange={(e) => setReceiptNote(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Upload Label / Receipt Image (optional)</label>
                <input
                  type="file"
                  accept="image/*,.pdf"
                  onChange={(e) =>
                    setReceiptFileName(e.target.files?.[0]?.name ?? "")
                  }
                />
              </div>

              {aiResult && !aiResult.approved && (
                <p style={{ color: "#b91c1c", fontSize: 13 }}>{aiResult.summary}</p>
              )}

              <div style={{ display: "flex", gap: 10, marginTop: 14, flexWrap: "wrap" }}>
                <button
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => void handleVerifyAndShip()}
                >
                  {busy
                    ? "AI Agent Verifying..."
                    : "AI Verify Proof & Generate QR #2"}
                </button>
                <button
                  className="btn btn-outline"
                  disabled={busy}
                  onClick={() => void handleRefund()}
                >
                  Simulate Deadline Refund
                </button>
              </div>
            </div>
          )}

          {stage === "shipped" && (
            <div>
              <h2>6. Buyer Delivery Confirmation</h2>
              <p className="muted">
                Scan QR #2 upon package arrival to execute{" "}
                <code>ConfirmDelivery</code> on the Aiken Escrow and release{" "}
                <strong>{selectedProduct.priceAda} ADA</strong> to{" "}
                <strong>{selectedProduct.sellerName}</strong>.
              </p>
              {aiResult && (
                <div className="pill ok" style={{ marginBottom: 12 }}>
                  AI Confidence {(aiResult.confidence * 100).toFixed(0)}% ·{" "}
                  <span className="mono">{aiResult.trackingHash}</span>
                </div>
              )}
              <div>
                <button
                  className="btn btn-dark"
                  disabled={busy}
                  onClick={() => void handleConfirmDelivery()}
                >
                  {busy
                    ? "Releasing Funds..."
                    : `Scan QR #2 & Release ${selectedProduct.priceAda} ADA`}
                </button>
              </div>
            </div>
          )}

          {(stage === "released" || stage === "refunded") && (
            <button className="btn btn-outline" onClick={handleReset}>
              Start New Order
            </button>
          )}
        </section>

        <aside className="card" style={{ textAlign: "center" }}>
          <h2>Aeropay Verification Pass</h2>

          {stage === "select" && (
            <div style={{ padding: "24px 0" }}>
              <div style={{ fontSize: 14, color: "var(--muted)" }}>
                Selected order
              </div>
              <div style={{ fontSize: 30, fontWeight: 800, margin: "8px 0" }}>
                {selectedProduct.priceAda} ADA
              </div>
              <span className="pill">Awaiting Escrow Lock…</span>
            </div>
          )}

          {stage === "locked" && (
            <div>
              <span className="pill ok">QR #1 · Payment Locked in Escrow</span>
              <div className="qr-frame">
                <img src={qr1Url} alt="QR 1 Payment Locked" />
              </div>
              <div style={{ fontSize: 22, fontWeight: 800 }}>
                {selectedProduct.priceAda} ADA Locked
              </div>
              <p className="muted">
                Seller scans QR #1 to confirm funds are secured on Cardano Preprod
                before dispatching.
              </p>
              <div className="mono">{lockTxHash}</div>
              <div style={{ marginTop: 8 }}>
                <a
                  href={preprodExplorerTxUrl(lockTxHash)}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: "var(--cyan-dark)", fontSize: 13 }}
                >
                  View Lock Tx on Preprod Cardanoscan ↗
                </a>
              </div>
            </div>
          )}

          {stage === "shipped" && (
            <div>
              <span className="pill ok">QR #2 · Shipping Certified by AI Agent</span>
              <div className="qr-frame">
                <img src={qr2Url} alt="QR 2 Shipping Certified" />
              </div>
              <div style={{ fontSize: 18, fontWeight: 700 }}>
                {carrier} · {trackingCode}
              </div>
              <p className="muted">
                Anchored on-chain via <code>ConfirmShipment</code>. Buyer scans
                QR #2 to unlock payout.
              </p>
              <div className="mono">{shipTxHash}</div>
              <div style={{ marginTop: 8 }}>
                <a
                  href={preprodExplorerTxUrl(shipTxHash)}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: "var(--cyan-dark)", fontSize: 13 }}
                >
                  View Shipment Tx on Preprod Cardanoscan ↗
                </a>
              </div>
            </div>
          )}

          {stage === "released" && (
            <div className="complete-box">
              <div className="complete-check">✓</div>
              <h3 style={{ margin: "0 0 6px", fontSize: 22 }}>
                Payment complete!
              </h3>
              <p style={{ margin: "0 0 12px", fontSize: 13, color: "#cbd5e1" }}>
                {selectedProduct.priceAda} ADA released by the Aiken Smart
                Contract to {selectedProduct.sellerName}.
              </p>
              <div className="mono" style={{ color: "#94a3b8" }}>
                {finalTxHash}
              </div>
              <div style={{ marginTop: 10 }}>
                <a
                  href={preprodExplorerTxUrl(finalTxHash)}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: "#38bdf8", fontSize: 13 }}
                >
                  Verify Settlement on Preprod Cardanoscan ↗
                </a>
              </div>
            </div>
          )}

          {stage === "refunded" && (
            <div className="complete-box">
              <div className="complete-check">↺</div>
              <h3 style={{ margin: "0 0 6px", fontSize: 22 }}>
                Refund executed!
              </h3>
              <p style={{ margin: "0 0 12px", fontSize: 13, color: "#cbd5e1" }}>
                Deadline elapsed without dispatch. {selectedProduct.priceAda} ADA
                returned to Buyer.
              </p>
              <div className="mono" style={{ color: "#94a3b8" }}>
                {finalTxHash}
              </div>
            </div>
          )}
        </aside>
      </main>
    </div>
  );
}
