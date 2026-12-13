import { useEffect, useId, useMemo, useState } from "react";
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

function AeropayLogo({ size = 38 }: { size?: number }) {
  const uid = useId();
  const gradId = `aeroGrad-${uid}`;
  const maskId = `aeroTagMask-${uid}`;
  return (
    <svg width={size} height={size} viewBox="0 0 44 44" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={gradId} x1="4" y1="4" x2="40" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1e299d" />
          <stop offset="52%" stopColor="#185ce4" />
          <stop offset="100%" stopColor="#099ff6" />
        </linearGradient>
        <mask id={maskId}>
          <rect width="44" height="44" fill="#ffffff" />
          <circle cx="28.5" cy="22" r="2.35" fill="#000000" transform="rotate(-45 22 22)" />
        </mask>
      </defs>
      <rect width="44" height="44" rx="10" fill={`url(#${gradId})`} />
      <g transform="rotate(-45 22 22)" mask={`url(#${maskId})`}>
        <path
          d="M11 16.5C11 15.12 12.12 14 13.5 14H25.8C26.55 14 27.27 14.32 27.76 14.88L32.65 20.38C33.48 21.31 33.48 22.69 32.65 23.62L27.76 29.12C27.27 29.68 26.55 30 25.8 30H13.5C12.12 30 11 28.88 11 27.5V16.5Z"
          fill="#ffffff"
        />
      </g>
    </svg>
  );
}

function ProductIcon({ id }: { id: string }) {
  if (id === "ORD-195") {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M2 20h20" />
      </svg>
    );
  }
  if (id === "ORD-045") {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
        <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
      </svg>
    );
  }
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="5" y="2" width="14" height="20" rx="3" />
      <path d="M12 18h.01" />
    </svg>
  );
}

export default function App() {
  const initialKey =
    import.meta.env.VITE_DEMETER_API_KEY ||
    import.meta.env.VITE_BLOCKFROST_API_KEY ||
    "";
  const initialKind: "demeter" | "blockfrost" = import.meta.env
    .VITE_BLOCKFROST_API_KEY
    ? "blockfrost"
    : "demeter";

  const [providerKind, setProviderKind] = useState<"demeter" | "blockfrost">(initialKind);
  const [providerKey, setProviderKey] = useState<string>(initialKey);
  const [showProviderBar, setShowProviderBar] = useState<boolean>(false);
  const [tip, setTip] = useState<PreprodTip>({ ok: false, source: "Demo Mode" });

  const [wallets, setWallets] = useState<string[]>([]);
  const [connectedWallet, setConnectedWallet] = useState<Cip30WalletInfo | null>(null);
  const [walletError, setWalletError] = useState<string>("");

  const [selectedProduct, setSelectedProduct] = useState<Product>(DEMO_PRODUCTS[0]!);
  const [customMode, setCustomMode] = useState<boolean>(false);
  const [customTitle, setCustomTitle] = useState<string>("Custom Escrow Order");
  const [customPriceAda, setCustomPriceAda] = useState<string>("120");

  const [stage, setStage] = useState<OrderStage>("select");
  const [busy, setBusy] = useState<boolean>(false);

  const [lockTxHash, setLockTxHash] = useState<string>("");
  const [qr1Url, setQr1Url] = useState<string>("");
  const [previewQrUrl, setPreviewQrUrl] = useState<string>("");

  const [carrier, setCarrier] = useState<string>("DHL Express");
  const [trackingCode, setTrackingCode] = useState<string>("DHL-998877-AR");
  const [receiptNote, setReceiptNote] = useState<string>(
    "Courier drop-off receipt #4419 — sealed parcel 1.4kg",
  );
  const [receiptFileName, setReceiptFileName] = useState<string>("");
  const [aiResult, setAiResult] = useState<AiVerificationResult | null>(null);

  const [shipTxHash, setShipTxHash] = useState<string>("");
  const [qr2Url, setQr2Url] = useState<string>("");
  const [finalTxHash, setFinalTxHash] = useState<string>("");

  const activeOrder = useMemo(() => {
    if (!customMode) {
      return selectedProduct;
    }
    const parsed = Number(customPriceAda);
    return {
      id: "ORD-CUSTOM",
      name: customTitle.trim() || "Custom Escrow Order",
      description: "Custom P2P order protected by Aiken Escrow & AI Verification.",
      priceAda: Number.isFinite(parsed) && parsed > 0 ? parsed : 10,
      sellerName: "Verified P2P Merchant",
      sellerAddress: selectedProduct.sellerAddress,
      badge: "Custom",
    };
  }, [customMode, customPriceAda, customTitle, selectedProduct]);

  useEffect(() => {
    setWallets(detectCip30Wallets());
    void checkPreprodConnection(providerKey, providerKind).then(setTip);
  }, []);

  useEffect(() => {
    void generateQrDataUrl({
      type: "aeropay-checkout-preview",
      orderId: activeOrder.id,
      priceAda: activeOrder.priceAda,
      validatorHash: ESCROW_VALIDATOR_HASH,
      network: "preprod",
    }).then(setPreviewQrUrl);
  }, [activeOrder]);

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
      const tx = await deterministicTxHash(`lock:${activeOrder.id}`);
      const payload = {
        type: "aeropay-payment-locked",
        version: 1,
        orderId: activeOrder.id,
        txHash: tx,
        validatorHash: ESCROW_VALIDATOR_HASH,
        priceAda: activeOrder.priceAda,
        sellerAddress: activeOrder.sellerAddress,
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
        orderId: activeOrder.id,
        carrier,
        trackingCode,
        receiptNote,
        fileName: receiptFileName || undefined,
      });
      setAiResult(result);
      if (!result.approved) return;

      const tx = await deterministicTxHash(`ship:${activeOrder.id}:${result.trackingHash}`);
      const qr = await generateQrDataUrl({
        type: "aeropay-shipping-certified",
        version: 1,
        orderId: activeOrder.id,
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
      const tx = await deterministicTxHash(`release:${activeOrder.id}`);
      setFinalTxHash(tx);
      setStage("released");
    } finally {
      setBusy(false);
    }
  }

  async function handleRefund() {
    setBusy(true);
    try {
      const tx = await deterministicTxHash(`refund:${activeOrder.id}`);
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

  const stepNum =
    stage === "select" ? 1 : stage === "locked" ? 2 : stage === "shipped" ? 3 : 4;

  const liveDatumJson = JSON.stringify(
    {
      order_id: activeOrder.id,
      price_lovelace: Math.round(activeOrder.priceAda * 1_000_000),
      state:
        stage === "shipped" || stage === "released"
          ? { Shipped: { tracking_hash: aiResult?.trackingHash ?? "sha256:..." } }
          : stage === "refunded"
            ? "Refunded"
            : "Locked",
      settings_paused: false,
    },
    null,
    2,
  );

  const displayedQr =
    stage === "locked" ? qr1Url : stage === "shipped" ? qr2Url : previewQrUrl;

  return (
    <>
      <div className="hero-backdrop">
        <div className="container">
          <header className="topbar">
            <div className="brand">
              <AeropayLogo size={38} />
              <div>
                <div className="brand-wordmark">AeroPay</div>
                <div className="brand-tag">Cardano Trust Market · Non-Custodial Escrow</div>
              </div>
            </div>

            <div className="nav-actions">
              <span className="pill pill-dark-cyan">
                <span className="dot-pulse" />
                Preprod Testnet
              </span>
              <span className={`pill ${tip.ok ? "pill-dark-ok" : "pill-dark-cyan"}`}>
                {tip.ok ? `Live Block #${tip.height}` : tip.source}
              </span>
              <button
                className="btn btn-ghost-dark"
                onClick={() => setShowProviderBar((v) => !v)}
              >
                {showProviderBar ? "Hide API Key" : "Preprod API Key"}
              </button>
              {connectedWallet ? (
                <span className="pill pill-dark-ok">Wallet: {connectedWallet.name}</span>
              ) : wallets.length > 0 ? (
                wallets.map((w) => (
                  <button
                    key={w}
                    className="btn btn-primary"
                    style={{ padding: "8px 14px", fontSize: 13 }}
                    onClick={() => void handleConnectWallet(w)}
                  >
                    Connect {w}
                  </button>
                ))
              ) : (
                <span className="pill pill-dark-cyan">Interactive Simulator</span>
              )}
            </div>
          </header>

          {showProviderBar && (
            <div className="provider-drawer">
              <strong style={{ fontSize: 13 }}>Preprod Provider:</strong>
              <select
                value={providerKind}
                onChange={(e) => setProviderKind(e.target.value as "demeter" | "blockfrost")}
              >
                <option value="demeter">Demeter (Blockfrost-compatible)</option>
                <option value="blockfrost">Blockfrost Preprod</option>
              </select>
              <input
                type="password"
                placeholder="Paste Preprod DEMETER_API_KEY or BLOCKFROST_API_KEY"
                value={providerKey}
                onChange={(e) => setProviderKey(e.target.value)}
              />
              <button
                className="btn btn-primary"
                style={{ padding: "8px 14px", fontSize: 13 }}
                onClick={() => void handleCheckPreprod()}
              >
                Verify Live Tip
              </button>
            </div>
          )}

          {walletError && (
            <p style={{ color: "#fca5a5", fontSize: 13, marginTop: 10 }}>{walletError}</p>
          )}

          <div className="hero-content">
            <div>
              <h1 className="hero-title">
                Trustless P2P Commerce.{" "}
                <span className="hero-gradient">Verified by AI.</span>{" "}
                Settled by Cardano.
              </h1>
              <p className="hero-sub">
                AI validates physical shipping labels and tracking proofs off-chain; our Plutus V3
                Aiken validator + ContractsLibrary Settings enforce deterministic custody and payout.
              </p>

              <div className="metrics-strip">
                <div className="metric-chip">
                  <strong>Plutus V3</strong> · Aiken Escrow
                </div>
                <div className="metric-chip">
                  <strong>ContractsLibrary</strong> · Settings + Auth
                </div>
                <div className="metric-chip">
                  <strong>2-QR Proof</strong> · Lock &amp; Dispatch
                </div>
                <div className="metric-chip">
                  <strong>0.5% Fee</strong> · vs 3–8% Legacy Escrow
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <main className="workspace">
        <div className="stepper">
          <div className={`step-card ${stepNum === 1 ? "active" : "done"}`}>
            <div className="step-num">{stepNum > 1 ? "✓" : "1"}</div>
            <div>
              <div className="step-label">Buyer Locks ADA</div>
              <div className="step-sub">Non-custodial script UTxO</div>
            </div>
          </div>
          <div className={`step-card ${stepNum === 2 ? "active" : stepNum > 2 ? "done" : ""}`}>
            <div className="step-num">{stepNum > 2 ? "✓" : "2"}</div>
            <div>
              <div className="step-label">QR #1 Escrow Proof</div>
              <div className="step-sub">Seller verifies custody</div>
            </div>
          </div>
          <div className={`step-card ${stepNum === 2 ? "active" : stepNum > 2 ? "done" : ""}`}>
            <div className="step-num">{stepNum > 2 ? "✓" : "3"}</div>
            <div>
              <div className="step-label">AI Dispatch + QR #2</div>
              <div className="step-sub">ConfirmShipment anchored</div>
            </div>
          </div>
          <div className={`step-card ${stepNum === 3 ? "active" : stepNum >= 4 ? "done" : ""}`}>
            <div className="step-num">{stepNum >= 4 ? "✓" : "4"}</div>
            <div>
              <div className="step-label">Confirm &amp; Release</div>
              <div className="step-sub">Deterministic payout</div>
            </div>
          </div>
        </div>

        <div className="grid">
          {/* LEFT WORKSPACE */}
          <section className="card">
            <div className="card-header">
              <div>
                <h2>
                  {stage === "select" && "1. Select Item & Lock Escrow"}
                  {stage === "locked" && "4–5. Seller Dispatch & AI Verification"}
                  {stage === "shipped" && "6. Buyer Delivery Confirmation"}
                  {stage === "released" && "Order Settled On-Chain"}
                  {stage === "refunded" && "Escrow Refunded"}
                </h2>
                <p className="muted" style={{ marginTop: 4 }}>
                  Validator Hash: <span className="mono">{ESCROW_VALIDATOR_HASH}</span>
                </p>
              </div>
              {stage === "select" && (
                <button
                  className="btn btn-outline"
                  style={{ padding: "7px 12px", fontSize: 12 }}
                  onClick={() => setCustomMode((v) => !v)}
                >
                  {customMode ? "Preset Items" : "+ Custom Order"}
                </button>
              )}
            </div>

            {stage === "select" && !customMode && (
              <div className="product-list">
                {DEMO_PRODUCTS.map((p) => (
                  <div
                    key={p.id}
                    className={`product-item ${selectedProduct.id === p.id ? "selected" : ""}`}
                    onClick={() => setSelectedProduct(p)}
                  >
                    <div className="product-left">
                      <div className="product-icon">
                        <ProductIcon id={p.id} />
                      </div>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 15 }}>{p.name}</div>
                        <div className="muted" style={{ fontSize: 12.5 }}>{p.description}</div>
                        <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>
                          Merchant: <strong>{p.sellerName}</strong>
                        </div>
                      </div>
                    </div>
                    <div style={{ textAlign: "right", minWidth: 105 }}>
                      <div className="price-ada">{p.priceAda} ADA</div>
                      <span className="pill pill-light" style={{ marginTop: 4 }}>
                        {p.badge}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {stage === "select" && customMode && (
              <div className="field-grid">
                <div className="field">
                  <label>Item Title</label>
                  <input value={customTitle} onChange={(e) => setCustomTitle(e.target.value)} />
                </div>
                <div className="field">
                  <label>Escrow Amount (ADA)</label>
                  <input
                    type="number"
                    min="2"
                    step="0.1"
                    value={customPriceAda}
                    onChange={(e) => setCustomPriceAda(e.target.value)}
                  />
                </div>
              </div>
            )}

            {stage === "select" && (
              <div style={{ marginTop: 18 }}>
                <button
                  className="btn btn-primary"
                  style={{ width: "100%", padding: "14px 20px", fontSize: 15 }}
                  disabled={busy}
                  onClick={() => void handleLockEscrow()}
                >
                  {busy
                    ? "Building Escrow Lock Transaction…"
                    : `Lock ${activeOrder.priceAda} ADA in Aiken Escrow →`}
                </button>
              </div>
            )}

            {stage === "locked" && (
              <div>
                <p className="muted">
                  Seller scanned <strong>QR #1</strong> and confirmed {activeOrder.priceAda} ADA is
                  safely locked. Upload shipping proof so the AI Agent validates and anchors{" "}
                  <code>tracking_hash</code> on Cardano.
                </p>

                <div className="field-grid">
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
                    <input value={trackingCode} onChange={(e) => setTrackingCode(e.target.value)} />
                  </div>
                </div>

                <div className="field">
                  <label>Dispatch Label / Receipt Metadata</label>
                  <input value={receiptNote} onChange={(e) => setReceiptNote(e.target.value)} />
                </div>

                <div className="field">
                  <label>Attach Courier Label / Receipt Photo (optional)</label>
                  <input
                    type="file"
                    accept="image/*,.pdf"
                    onChange={(e) => setReceiptFileName(e.target.files?.[0]?.name ?? "")}
                  />
                </div>

                {aiResult && !aiResult.approved && (
                  <p style={{ color: "#b91c1c", fontSize: 13, marginTop: 10 }}>
                    {aiResult.summary}
                  </p>
                )}

                <div style={{ display: "flex", gap: 10, marginTop: 16, flexWrap: "wrap" }}>
                  <button
                    className="btn btn-primary"
                    style={{ flex: 1 }}
                    disabled={busy}
                    onClick={() => void handleVerifyAndShip()}
                  >
                    {busy ? "AI Agent Verifying Evidence…" : "AI Verify Proof & Generate QR #2 →"}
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
                <div className="ai-console">
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                    <strong>AI Verification Agent · Physical Proof Approved</strong>
                    <span style={{ color: "#4ade80", fontWeight: 700 }}>
                      {((aiResult?.confidence ?? 0.97) * 100).toFixed(0)}% Confidence
                    </span>
                  </div>
                  <div className="ai-bar">
                    <div className="ai-bar-fill" style={{ width: "97%" }} />
                  </div>
                  <div className="mono" style={{ color: "#38bdf8" }}>
                    tracking_hash: {aiResult?.trackingHash}
                  </div>
                </div>

                <p className="muted" style={{ marginTop: 14 }}>
                  Buyer scans <strong>QR #2</strong> upon delivery to execute{" "}
                  <code>ConfirmDelivery</code> and release{" "}
                  <strong>{activeOrder.priceAda} ADA</strong> to{" "}
                  <strong>{activeOrder.sellerName}</strong>.
                </p>

                <button
                  className="btn btn-primary"
                  style={{ width: "100%", padding: "14px 20px", fontSize: 15, marginTop: 6 }}
                  disabled={busy}
                  onClick={() => void handleConfirmDelivery()}
                >
                  {busy
                    ? "Signing ConfirmDelivery…"
                    : `Scan QR #2 & Release ${activeOrder.priceAda} ADA to Seller ✓`}
                </button>
              </div>
            )}

            {(stage === "released" || stage === "refunded") && (
              <div style={{ marginTop: 12 }}>
                <p className="muted">
                  Settlement finalized cleanly via the Aiken <code>escrow</code> validator. Start
                  another order to replay the full 2-QR lifecycle.
                </p>
                <button className="btn btn-dark" onClick={handleReset}>
                  Start New Order
                </button>
              </div>
            )}

            <div className="datum-box">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong style={{ fontSize: 12.5 }}>Live On-Chain EscrowDatum Inspector</strong>
                <span className="pill pill-ok" style={{ padding: "3px 9px", fontSize: 11 }}>
                  ContractsLibrary Settings: Active
                </span>
              </div>
              <pre>{liveDatumJson}</pre>
            </div>
          </section>

          {/* RIGHT SHOWCASE: AEROPAY DUAL-PASS (QR + PHONE PREVIEW) */}
          <aside className="dual-pass">
            <div className="qr-ticket">
              <div className="qr-brackets">
                <span className="corner tl" />
                <span className="corner tr" />
                <span className="corner bl" />
                <span className="corner br" />
                {displayedQr && <img src={displayedQr} alt="Aeropay QR Pass" />}
              </div>

              <div style={{ flex: 1 }}>
                <span className="pill pill-light">
                  {stage === "select" && "Checkout Preview"}
                  {stage === "locked" && "QR #1 · Payment Locked"}
                  {stage === "shipped" && "QR #2 · Shipping Certified"}
                  {stage === "released" && "Settled · Delivered"}
                  {stage === "refunded" && "Settled · Refunded"}
                </span>

                <div style={{ fontSize: 14, color: "var(--muted)", marginTop: 10 }}>
                  {stage === "select"
                    ? "Scan to pay"
                    : stage === "locked"
                      ? "Escrow UTxO Locked"
                      : stage === "shipped"
                        ? `${carrier} · ${trackingCode}`
                        : "Final Settlement"}
                </div>
                <div className="price-ada" style={{ fontSize: 30, margin: "4px 0" }}>
                  {activeOrder.priceAda} ADA
                </div>
                <div className="muted" style={{ fontSize: 12.5 }}>
                  {stage === "select" && "Pending buyer escrow signature…"}
                  {stage === "locked" && "Seller verifies QR #1 before shipping."}
                  {stage === "shipped" && "Buyer scans QR #2 on delivery."}
                  {stage === "released" && "Funds transferred to Seller."}
                  {stage === "refunded" && "Funds returned to Buyer."}
                </div>

                {(lockTxHash || shipTxHash || finalTxHash) && (
                  <a
                    className="explorer-link"
                    href={preprodExplorerTxUrl(finalTxHash || shipTxHash || lockTxHash)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    View on Preprod Cardanoscan ↗
                  </a>
                )}
              </div>
            </div>

            <div className="phone-shell">
              <div className="phone-screen">
                <div className="phone-notch" />
                <div
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <AeropayLogo size={26} />
                  <span className="brand-wordmark-dark">AeroPay</span>
                </div>

                <div className="phone-status-card">
                  <div className="phone-check">
                    {stage === "released"
                      ? "✓"
                      : stage === "refunded"
                        ? "↺"
                        : stage === "shipped"
                          ? "2"
                          : stage === "locked"
                            ? "1"
                            : "•"}
                  </div>
                  <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: "-0.02em" }}>
                    {stage === "select" && "Ready for Escrow"}
                    {stage === "locked" && "Escrow locked!"}
                    {stage === "shipped" && "Dispatch certified!"}
                    {stage === "released" && "Payment complete!"}
                    {stage === "refunded" && "Refund complete!"}
                  </div>
                  <p style={{ margin: "8px 0 0", fontSize: 12.5, color: "#94a3b8", lineHeight: 1.45 }}>
                    {stage === "select" &&
                      `${activeOrder.name} · ${activeOrder.priceAda} ADA protected by Aiken`}
                    {stage === "locked" &&
                      `QR #1 active. Waiting for ${activeOrder.sellerName} to upload courier proof.`}
                    {stage === "shipped" &&
                      `QR #2 anchored on-chain (${trackingCode}). Ready for buyer scan.`}
                    {stage === "released" &&
                      `${activeOrder.priceAda} ADA released deterministically to ${activeOrder.sellerName}.`}
                    {stage === "refunded" &&
                      `Deadline passed — ${activeOrder.priceAda} ADA returned to Buyer wallet.`}
                  </p>
                </div>
              </div>
            </div>
          </aside>
        </div>
      </main>
    </>
  );
}
