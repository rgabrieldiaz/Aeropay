# Cardano Trust Market (Aeropay) — Escrow Protocol Specification

## Overview

**Cardano Trust Market (Aeropay)** is a non-custodial P2P marketplace escrow protocol on Cardano.
It separates **physical-world evidence verification** (performed off-chain by an AI Agent) from **financial custody and settlement** (enforced deterministically on-chain by an Aiken validator).

- Funds are locked directly in the `escrow` script address—never in an agent's wallet.
- Each order progresses through a two-QR verification flow:
  1. **QR #1 (Payment Locked):** Confirms the buyer's ADA is locked on-chain so the seller can safely ship.
  2. **QR #2 (Shipping Certified):** Generated after the AI Agent verifies the seller's shipping label, tracking number, and carrier receipt, anchoring `tracking_hash` on-chain.
- Protocol pause/emergency governance is integrated via IOG's [contracts-library](https://github.com/input-output-hk/contracts-library) **Settings** protocol, and participant authorization uses `contracts_library/authorization`.

## Actors

| Actor | Credential | Role |
|---|---|---|
| **Buyer** | `buyer: Credential` | Locks `price_lovelace` into the escrow, scans QR #2 on delivery, and signs `ConfirmDelivery` (or `Refund` after `deadline`). |
| **Seller** | `seller: Credential` | Verifies QR #1, ships the physical item, submits shipping proof to the AI Agent, and receives `price_lovelace` upon `ConfirmDelivery`. |
| **Agent** | `agent: Credential` | Off-chain AI verifier that validates shipping evidence, anchors `tracking_hash` on-chain via `ConfirmShipment`, and generates QR #2. Cannot steal or redirect funds. |
| **Admin** | Settings NFT owner | Manages the `contracts-library` Settings UTxO (`pause_protocol: Bool`). |

## Validator: `escrow` (Spending)

### Parameters

- `settings_policy: PolicyId` — Policy ID of the `contracts-library` Settings NFT.
- `settings_token_name: AssetName` — Asset name of the Settings NFT (`"settings"`).

### Datum (`EscrowDatum`)

```aiken
pub type EscrowState {
  Locked
  Shipped { tracking_hash: ByteArray }
}

pub type EscrowDatum {
  order_id: ByteArray,
  buyer: Credential,
  seller: Credential,
  agent: Credential,
  price_lovelace: Int,
  deadline: Int, // POSIX ms
  state: EscrowState,
}
```

### Redeemer (`EscrowAction`)

| Action | Preconditions | Authorization | State / Outputs |
|---|---|---|---|
| `ConfirmShipment { tracking_hash }` | `!settings.pause_protocol`, `state == Locked`, `length(tracking_hash) > 0` | `is_authorized(datum.agent, ...)` | Continuing output at same script address with `lovelace >= price_lovelace` and `state = Shipped { tracking_hash }`; all other datum fields unchanged. |
| `ConfirmDelivery` | `!settings.pause_protocol`, `state == Shipped { .. }` | `is_authorized(datum.buyer, ...)` | Output paying `>= price_lovelace` to `datum.seller` payment credential. |
| `Refund` | `state == Locked`, `validity_range` entirely after `datum.deadline` (allowed even if paused) | `is_authorized(datum.buyer, ...)` | Output paying `>= price_lovelace` to `datum.buyer` payment credential. |

## Security Invariants

1. **Non-custodial AI:** The AI Agent (`agent`) can only transition `Locked -> Shipped { tracking_hash }`. It cannot trigger `ConfirmDelivery` or `Refund`, nor alter `buyer`, `seller`, `price_lovelace`, or `deadline`.
2. **Double-satisfaction protection:** Each transaction spends at most one input from the `escrow` script address.
3. **No trapped funds on pause:** `Refund` does not block when `pause_protocol == True`, ensuring buyers can always recover funds past `deadline` if the protocol is paused.
4. **Shipping immutability:** Once `Shipped { tracking_hash }` is recorded, `Refund` is disallowed and funds can only be released to `seller` via `ConfirmDelivery`.
