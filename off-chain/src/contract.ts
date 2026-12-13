import {
  applyParamsToScript,
  BuiltinByteString,
  BuiltTx,
  deserializeAddress,
  deserializeDatum,
  guard,
  IFetcher,
  Integer,
  ISubmitter,
  mConStr0,
  mConStr1,
  mConStr2,
  NetworkInput,
  output,
  referenceInput,
  resolveScriptHash,
  spend,
  stringToHex,
  TxBuilder,
  TxWallet,
  UTxO,
  validity,
} from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";

// Core, framework-agnostic bindings for Cardano Trust Market (Aeropay) Escrow,
// gated by the contracts-library Settings protocol (beta). Safe to import in
// both browser frontends and Node backends.

/** Plutus language version the on-chain validators are compiled to. */
export const LANGUAGE_VERSION = "V3" as const;

export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

export type EscrowValidators = {
  /** Compiled code of the `escrow` spending validator. */
  escrow: string;
};

/**
 * The Settings instance that can pause new shipments/deliveries: the settings
 * NFT (policy id + hex token name) and the address of the UTxO holding it.
 */
export type SettingsRef = {
  policyId: string;
  tokenName: string;
  address: string;
};

export type EscrowScriptInfo = {
  scriptCbor: string;
  scriptHash: string;
  scriptAddress: string;
};

export type EscrowState =
  | { kind: "Locked" }
  | { kind: "Shipped"; trackingHash: string };

export type EscrowOrderParams = {
  orderId: string;
  buyerAddress: string;
  sellerAddress: string;
  agentAddress: string;
  priceLovelace: bigint;
  /** POSIX ms after which the buyer can claim a Refund if not shipped. */
  deadline: number;
};

/** QR #1 payload: generated after payment is locked on-chain in Escrow. */
export type PaymentQrPayload = {
  type: "aeropay-payment-locked";
  version: 1;
  orderId: string;
  txHash: string;
  scriptAddress: string;
  priceLovelace: string;
  sellerAddress: string;
  network: string;
};

/** QR #2 payload: generated after the AI Agent certifies shipping evidence. */
export type ShippingQrPayload = {
  type: "aeropay-shipping-certified";
  version: 1;
  orderId: string;
  txHash: string;
  trackingHash: string;
  trackingCode: string;
  carrier: string;
  network: string;
};

export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(
      `Validator "${suffix}" not found in blueprint. Available: ${known}`,
    );
  }
  return validator.compiledCode;
}

export function getEscrowValidator(blueprint: Blueprint): EscrowValidators {
  return {
    escrow: findValidator(blueprint, "escrow.spend"),
  };
}

export { bundledBlueprint };

export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

export function getBundledValidators(): EscrowValidators {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then run the " +
        "off-chain `just build`.",
    );
  }
  return getEscrowValidator(bundledBlueprint);
}

export type EscrowProvider = IFetcher & ISubmitter;

export async function findSettingsUtxo(
  fetcher: IFetcher,
  settings: SettingsRef,
): Promise<UTxO | undefined> {
  const utxos = await fetcher.fetchAddressUTxOs(
    settings.address,
    settings.policyId + settings.tokenName,
  );
  return utxos.find((u) => u.output.plutusData !== undefined);
}

function paymentKeyHashOf(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) {
    throw new Error(`Address has no payment key hash: ${address}`);
  }
  return pubKeyHash;
}

/** Encode `EscrowDatum` matching `on-chain/validators/escrow.ak`. */
export function encodeEscrowDatum(
  params: EscrowOrderParams,
  state: EscrowState,
) {
  const buyerPkh = paymentKeyHashOf(params.buyerAddress);
  const sellerPkh = paymentKeyHashOf(params.sellerAddress);
  const agentPkh = paymentKeyHashOf(params.agentAddress);

  const encodedState =
    state.kind === "Locked"
      ? mConStr0([])
      : mConStr1([stringToHex(state.trackingHash)]);

  return mConStr0([
    stringToHex(params.orderId),
    mConStr0([buyerPkh]),
    mConStr0([sellerPkh]),
    mConStr0([agentPkh]),
    params.priceLovelace,
    params.deadline,
    encodedState,
  ]);
}

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  bytes?: string;
  int?: number | bigint;
};

function hexToUtf8(hex: string): string {
  const bytes = new Uint8Array(
    (hex.match(/.{1,2}/g) ?? []).map((b) => parseInt(b, 16)),
  );
  return new TextDecoder().decode(bytes);
}

/** Decode `EscrowDatum` from a UTxO's `plutusData` hex string. */
export function decodeEscrowDatum(plutusData: string): {
  orderId: string;
  buyerPkh: string;
  sellerPkh: string;
  agentPkh: string;
  priceLovelace: bigint;
  deadline: number;
  state: EscrowState;
} {
  const json = deserializeDatum<PlutusJson>(plutusData);
  const fields = json.fields ?? [];
  const orderId = hexToUtf8((fields[0] as BuiltinByteString).bytes ?? "");
  const buyerPkh = (fields[1]?.fields?.[0] as BuiltinByteString)?.bytes ?? "";
  const sellerPkh = (fields[2]?.fields?.[0] as BuiltinByteString)?.bytes ?? "";
  const agentPkh = (fields[3]?.fields?.[0] as BuiltinByteString)?.bytes ?? "";
  const priceLovelace = BigInt((fields[4] as Integer).int);
  const deadline = Number((fields[5] as Integer).int);
  const stateNode = fields[6];
  const stateIdx = Number(stateNode?.constructor ?? 0);
  const state: EscrowState =
    stateIdx === 1
      ? {
          kind: "Shipped",
          trackingHash: hexToUtf8(
            (stateNode?.fields?.[0] as BuiltinByteString)?.bytes ?? "",
          ),
        }
      : { kind: "Locked" };

  return {
    orderId,
    buyerPkh,
    sellerPkh,
    agentPkh,
    priceLovelace,
    deadline,
    state,
  };
}

/** Build the QR #1 payload after buyer funds are locked on-chain. */
export function buildPaymentQrPayload(input: {
  orderId: string;
  txHash: string;
  scriptAddress: string;
  priceLovelace: bigint;
  sellerAddress: string;
  network?: string;
}): PaymentQrPayload {
  return {
    type: "aeropay-payment-locked",
    version: 1,
    orderId: input.orderId,
    txHash: input.txHash,
    scriptAddress: input.scriptAddress,
    priceLovelace: input.priceLovelace.toString(),
    sellerAddress: input.sellerAddress,
    network: input.network ?? "preprod",
  };
}

/** Build the QR #2 payload after the AI Agent certifies shipping evidence. */
export function buildShippingQrPayload(input: {
  orderId: string;
  txHash: string;
  trackingHash: string;
  trackingCode: string;
  carrier: string;
  network?: string;
}): ShippingQrPayload {
  return {
    type: "aeropay-shipping-certified",
    version: 1,
    orderId: input.orderId,
    txHash: input.txHash,
    trackingHash: input.trackingHash,
    trackingCode: input.trackingCode,
    carrier: input.carrier,
    network: input.network ?? "preprod",
  };
}

export type EscrowContractInput = {
  provider: EscrowProvider;
  network: NetworkInput;
  wallet: TxWallet;
  settings: SettingsRef;
};

export class EscrowContract {
  private readonly provider: EscrowProvider;
  private readonly wallet: TxWallet;
  private readonly settings: SettingsRef;
  private readonly builder: TxBuilder;
  private readonly escrowCompiledCode: string;

  constructor(input: EscrowContractInput) {
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.settings = input.settings;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.escrowCompiledCode = getBundledValidators().escrow;
  }

  /** Derive the parameterised Escrow script CBOR, hash, and address. */
  getScript(): EscrowScriptInfo {
    const scriptCbor = applyParamsToScript(this.escrowCompiledCode, [
      this.settings.policyId,
      this.settings.tokenName,
    ]);
    const scriptHash = resolveScriptHash(scriptCbor, LANGUAGE_VERSION);
    const scriptAddress = this.builder.scriptAddress({
      code: scriptCbor,
      version: LANGUAGE_VERSION,
    });
    return { scriptCbor, scriptHash, scriptAddress };
  }

  /** Step 1: Buyer locks `priceLovelace` into the Escrow script with `Locked` state. */
  lockOrder = async (params: EscrowOrderParams): Promise<BuiltTx> => {
    const { scriptAddress } = this.getScript();
    const datum = encodeEscrowDatum(params, { kind: "Locked" });

    return this.builder.build(
      [
        output({
          address: scriptAddress,
          value: { lovelace: params.priceLovelace },
          datum: { type: "inline", data: datum },
          label: "escrowLock",
        }),
      ],
      { payer: this.wallet },
    );
  };

  /**
   * Step 5: AI Agent certifies shipping evidence by anchoring `trackingHash`
   * on-chain, transitioning `Locked -> Shipped { tracking_hash }`.
   */
  confirmShipment = async (
    escrowUtxo: UTxO,
    params: EscrowOrderParams,
    trackingHash: string,
  ): Promise<BuiltTx> => {
    const settingsUtxo = await findSettingsUtxo(this.provider, this.settings);
    if (settingsUtxo === undefined) {
      throw new Error(
        `Settings UTxO not found at ${this.settings.address}. ` +
          "Launch the Settings instance first (`just settings-init`).",
      );
    }

    const { scriptCbor, scriptAddress } = this.getScript();
    const agentPkh = paymentKeyHashOf(params.agentAddress);
    const nextDatum = encodeEscrowDatum(params, {
      kind: "Shipped",
      trackingHash,
    });

    return this.builder.build(
      [
        spend.plutus({
          utxo: escrowUtxo,
          script: { code: scriptCbor, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr0([stringToHex(trackingHash)]) },
          label: "escrowConfirmShipment",
        }),
        referenceInput({ utxo: settingsUtxo, label: "settings" }),
        guard.pubKey({ keyHash: agentPkh }),
        output({
          address: scriptAddress,
          value: { lovelace: params.priceLovelace },
          datum: { type: "inline", data: nextDatum },
          label: "escrowShipped",
        }),
      ],
      { payer: this.wallet },
    );
  };

  /** Step 6: Buyer scans QR #2, confirms delivery, and releases ADA to Seller. */
  confirmDelivery = async (
    escrowUtxo: UTxO,
    params: EscrowOrderParams,
  ): Promise<BuiltTx> => {
    const settingsUtxo = await findSettingsUtxo(this.provider, this.settings);
    if (settingsUtxo === undefined) {
      throw new Error(
        `Settings UTxO not found at ${this.settings.address}. ` +
          "Launch the Settings instance first (`just settings-init`).",
      );
    }

    const { scriptCbor } = this.getScript();
    const buyerPkh = paymentKeyHashOf(params.buyerAddress);

    return this.builder.build(
      [
        spend.plutus({
          utxo: escrowUtxo,
          script: { code: scriptCbor, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr1([]) },
          label: "escrowConfirmDelivery",
        }),
        referenceInput({ utxo: settingsUtxo, label: "settings" }),
        guard.pubKey({ keyHash: buyerPkh }),
        output({
          address: params.sellerAddress,
          value: { lovelace: params.priceLovelace },
          label: "sellerPayout",
        }),
      ],
      { payer: this.wallet },
    );
  };

  /** Refund: Buyer reclaims funds after `deadline` if seller never shipped. */
  refund = async (
    escrowUtxo: UTxO,
    params: EscrowOrderParams,
    validFromMs: number,
  ): Promise<BuiltTx> => {
    const { scriptCbor } = this.getScript();
    const buyerPkh = paymentKeyHashOf(params.buyerAddress);

    return this.builder.build(
      [
        spend.plutus({
          utxo: escrowUtxo,
          script: { code: scriptCbor, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr2([]) },
          label: "escrowRefund",
        }),
        validity({ from: validFromMs }),
        guard.pubKey({ keyHash: buyerPkh }),
        output({
          address: params.buyerAddress,
          value: { lovelace: params.priceLovelace },
          label: "buyerRefund",
        }),
      ],
      { payer: this.wallet },
    );
  };

  /** Find the Escrow UTxO produced by a `lockOrder` or `confirmShipment` tx. */
  getOrderUtxo = async (txHash: string): Promise<UTxO | undefined> => {
    const { scriptAddress } = this.getScript();
    const utxos = await this.provider.fetchUTxOs(txHash);
    return utxos.find(
      (u) =>
        u.output.address === scriptAddress && u.output.plutusData !== undefined,
    );
  };
}
