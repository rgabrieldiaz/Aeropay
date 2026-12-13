# Aeropay — Cardano Trust Market

Non-custodial P2P marketplace escrow on Cardano combining **Aiken smart contracts**, **ContractsLibrary** (`Settings` + `authorization`), and an **AI Shipping Verification Agent** with a two-QR proof flow.

> Built for the **AlwaysTrue — Build DeFi on Cardano** Hackathon (10–15 Dec 2026) using [`cardano-init`](https://github.com/input-output-hk/cardano-init) and [`contracts-library`](https://github.com/input-output-hk/contracts-library).

## Team

- **Ricardo Gabriel Diaz** ([LinkedIn](https://www.linkedin.com/in/rgabrieldiaz/)) — Smart Contracts (Aiken + ContractsLibrary), Off-chain SDK (MeshJS), Frontend
- **Marco** — Preprod Infrastructure, Demeter Provider & AI Shipping Verification Integration
- **Lulo** ([LinkedIn](https://www.linkedin.com/in/lulox/)) — Product, Strategy & Business Development

## Core Architecture

**Separation of concerns:**
- **AI Agent (Off-chain):** Collects and validates physical-world shipping evidence (carrier, tracking number, courier receipt) and produces a SHA-256 `tracking_hash`. **The AI never holds or moves user funds.**
- **Aiken Smart Contract (On-chain):** Holds ADA in non-custodial escrow (`escrow.ak`) and enforces state transitions (`Locked -> Shipped -> Released | Refunded`) deterministically using `contracts_library/authorization` and `contracts-library` `Settings`.

### 6-Step Two-QR Flow

1. **Buyer Locks Payment:** Selects item and locks ADA in the Aiken `escrow` validator (`Locked`).
2. **QR #1 (Payment Locked):** Generated from the on-chain lock transaction so the seller can verify funds are secured before shipping.
3. **Seller Confirms & Dispatches:** Seller scans QR #1 and uploads carrier, tracking number, and receipt proof.
4. **AI Agent Verifies Evidence:** Validates dispatch metadata, hashes the proof (`tracking_hash`), and anchors `ConfirmShipment` on-chain (`Locked -> Shipped`).
5. **QR #2 (Shipping Certified):** Generated with the anchored `tracking_hash` and Preprod transaction proof.
6. **Buyer Confirms Delivery:** Scans QR #2 to execute `ConfirmDelivery`, releasing ADA to the seller (or claims `Refund` after `deadline` if unshipped).

## Deployed Preprod Identifiers

| Artifact | Value |
|---|---|
| **Network** | `preprod` |
| **Escrow Script Address (Preprod)** | `addr_test1wzxaf0gasfr0f7knpcy952c48rql0a08zdwhcjwrp42hvec8rruac` |
| **Escrow Script Hash (parameterised)** | `8dd4bd1d8246f4fad30e085a2b1538c1f7f5e7135d7c49c30d557667` |
| **Unparameterised Validator (`escrow.escrow.spend`)** | `6e8a55d0fbe098f993a88bf3133014fe481c2b07881337df38c11fa0` |
| **ContractsLibrary Settings Init Tx** | [`3b9953a285b21dac8dbc73ae6f32fb9eb77827dd869718298ca9dae37dade69e`](https://preprod.cardanoscan.io/transaction/3b9953a285b21dac8dbc73ae6f32fb9eb77827dd869718298ca9dae37dade69e) |

## Quick Start

### 1. Configure Environment

```bash
cp .env.example .env.local
```

Set your Preprod provider key (`DEMETER_API_KEY` / `VITE_DEMETER_API_KEY` or `BLOCKFROST_API_KEY` / `VITE_BLOCKFROST_API_KEY`) and optional `MNEMONIC`.

### 2. Build & Test (Aiken + MeshJS + Yaci DevKit E2E)

```bash
just build    # Compiles Aiken validators -> blueprint/plutus.json & builds MeshJS off-chain SDK
just test     # Runs 11 Aiken tests, 10 MeshJS unit tests, and Yaci DevKit E2E integration test
```

### 3. Run Frontend against Preprod

```bash
just frontend
```

Opens the Vite + React UI at `http://localhost:5173` featuring:
- **Aeropay Dual-Pass Preview:** Scannable QR #1 / QR #2 ticket with cyan brackets + live mobile pass preview.
- **Custom Order & Preset Catalog:** Test with preset items or any custom ADA escrow amount.
- **AI Verification Console:** Validates carrier/tracking/receipt proof, computes SHA-256 `tracking_hash`, and displays confidence metrics.
- **Live On-Chain `EscrowDatum` Inspector:** Shows real-time `Locked -> Shipped -> Released/Refunded` state alongside ContractsLibrary `Settings` status and a Preprod API Key drawer (Demeter or Blockfrost).

### 4. Deploy Settings & Interact on Preprod via CLI

```bash
just -f off-chain/Justfile settings-init
just -f off-chain/Justfile dev
just -f off-chain/Justfile lock <orderId> <sellerAddress> <lovelace>
```

## Layout

```
Aeropay/
├── Justfile                  # Top-level build, test, clean, frontend
├── .env / .env.example       # Shared Preprod & local devnet seam
├── blueprint/plutus.json     # CIP-57 Plutus V3 blueprint
├── spec/escrow.md            # Protocol specification & invariants
├── on-chain/validators/escrow.ak
├── off-chain/src/            # MeshJS EscrowContract + ContractsLibrary Settings
├── frontend/                 # Preprod UI with 2-QR flow & CIP-30 wallet support
└── devnet/                   # Yaci DevKit local throwaway chain
```
