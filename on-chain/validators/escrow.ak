use aiken/collection/list
use aiken/interval.{Interval, IntervalBound, IntervalBoundType, is_entirely_after}
use aiken/primitive/bytearray
use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId, from_lovelace, lovelace_of}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, placeholder,
  resolve_input,
}
use contracts_library/authorization.{is_authorized}
use helpers.{
  mock_output_reference, test_settings_policy, test_settings_token_name,
  with_settings,
}
use protocol_settings

/// Lifecycle state of an escrow order.
pub type EscrowState {
  Locked
  Shipped { tracking_hash: ByteArray }
}

/// Inline datum locked with each marketplace order UTxO.
pub type EscrowDatum {
  order_id: ByteArray,
  buyer: Credential,
  seller: Credential,
  agent: Credential,
  price_lovelace: Int,
  deadline: Int,
  state: EscrowState,
}

/// Actions permitted on an escrow UTxO.
pub type EscrowAction {
  ConfirmShipment { tracking_hash: ByteArray }
  ConfirmDelivery
  Refund
}

/// Spending validator for Cardano Trust Market (Aeropay).
/// Integrates contracts-library Settings (`pause_protocol`) and pluggable
/// `authorization.is_authorized` credentials.
validator escrow(settings_policy: PolicyId, settings_token_name: AssetName) {
  spend(
    datum_opt: Option<EscrowDatum>,
    redeemer: EscrowAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(datum) = datum_opt
    let own_output = resolve_input(tx.inputs, own_ref)
    let own_address = own_output.address

    // Prevent double-satisfaction by allowing at most one escrow input per tx.
    let single_script_input =
      list.count(tx.inputs, fn(inp) { inp.output.address == own_address }) == 1

    when redeemer is {
      ConfirmShipment { tracking_hash } -> {
        let settings =
          protocol_settings.read(tx, settings_policy, settings_token_name)
        let expected_datum: Data =
          EscrowDatum { ..datum, state: Shipped { tracking_hash } }
        let has_continuing_output =
          list.any(
            tx.outputs,
            fn(out) {
              out.address == own_address && lovelace_of(out.value) >= datum.price_lovelace && out.datum == InlineDatum(
                expected_datum,
              )
            },
          )
        !settings.pause_protocol && single_script_input && datum.state == Locked && bytearray.length(
          tracking_hash,
        ) > 0 && is_authorized(datum.agent, tx.extra_signatories, tx.withdrawals) && has_continuing_output
      }

      ConfirmDelivery -> {
        let settings =
          protocol_settings.read(tx, settings_policy, settings_token_name)
        let is_shipped =
          when datum.state is {
            Shipped { .. } -> True
            Locked -> False
          }
        let pays_seller =
          list.any(
            tx.outputs,
            fn(out) {
              out.address.payment_credential == datum.seller && lovelace_of(
                out.value,
              ) >= datum.price_lovelace
            },
          )
        !settings.pause_protocol && single_script_input && is_shipped && is_authorized(
          datum.buyer,
          tx.extra_signatories,
          tx.withdrawals,
        ) && pays_seller
      }

      Refund -> {
        // Refunds remain enabled even if the protocol is paused so buyer funds
        // can never be trapped past the shipping deadline.
        let past_deadline =
          is_entirely_after(tx.validity_range, datum.deadline)
        let pays_buyer =
          list.any(
            tx.outputs,
            fn(out) {
              out.address.payment_credential == datum.buyer && lovelace_of(
                out.value,
              ) >= datum.price_lovelace
            },
          )
        single_script_input && datum.state == Locked && past_deadline && is_authorized(
          datum.buyer,
          tx.extra_signatories,
          tx.withdrawals,
        ) && pays_buyer
      }
    }
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------
// ------------------------------------------------------------------------------

const buyer_pkh =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const seller_pkh =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
const agent_pkh =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
const test_order_id = "order-001"
const test_tracking = "tracking-sha256-proof"
const test_price = 10_000_000
const test_deadline = 1_700_000_000_000

fn script_address() -> address.Address {
  address.from_script(
    #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
  )
}

fn make_datum(state: EscrowState) -> EscrowDatum {
  EscrowDatum {
    order_id: test_order_id,
    buyer: address.VerificationKey(buyer_pkh),
    seller: address.VerificationKey(seller_pkh),
    agent: address.VerificationKey(agent_pkh),
    price_lovelace: test_price,
    deadline: test_deadline,
    state,
  }
}

fn make_escrow_input(datum: EscrowDatum) -> Input {
  let d: Data = datum
  Input {
    output_reference: mock_output_reference(0),
    output: Output {
      address: script_address(),
      value: from_lovelace(test_price),
      datum: InlineDatum(d),
      reference_script: None,
    },
  }
}

fn make_payout_output(pkh: ByteArray, lovelace: Int) -> Output {
  Output {
    address: address.from_verification_key(pkh),
    value: from_lovelace(lovelace),
    datum: transaction.NoDatum,
    reference_script: None,
  }
}

fn make_continuing_output(datum: EscrowDatum) -> Output {
  let d: Data = datum
  Output {
    address: script_address(),
    value: from_lovelace(test_price),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn after_interval(point: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound {
      bound_type: IntervalBoundType.Finite(point),
      is_inclusive: False,
    },
    upper_bound: IntervalBound {
      bound_type: IntervalBoundType.PositiveInfinity,
      is_inclusive: False,
    },
  }
}

fn run_escrow(
  datum: EscrowDatum,
  action: EscrowAction,
  tx: Transaction,
) -> Bool {
  escrow.spend(
    test_settings_policy,
    test_settings_token_name,
    Some(datum),
    action,
    mock_output_reference(0),
    tx,
  )
}

test success_confirm_shipment() {
  let datum = make_datum(Locked)
  let next_datum = make_datum(Shipped { tracking_hash: test_tracking })
  let tx =
    Transaction {
      ..placeholder,
      inputs: [make_escrow_input(datum)],
      outputs: [make_continuing_output(next_datum)],
      extra_signatories: [agent_pkh],
    }
      |> with_settings(False)
  run_escrow(datum, ConfirmShipment { tracking_hash: test_tracking }, tx)
}

test fail_confirm_shipment_when_paused() fail {
  let datum = make_datum(Locked)
  let next_datum = make_datum(Shipped { tracking_hash: test_tracking })
  let tx =
    Transaction {
      ..placeholder,
      inputs: [make_escrow_input(datum)],
      outputs: [make_continuing_output(next_datum)],
      extra_signatories: [agent_pkh],
    }
      |> with_settings(True)
  run_escrow(datum, ConfirmShipment { tracking_hash: test_tracking }, tx)
}

test fail_confirm_shipment_unauthorized_agent() fail {
  let datum = make_datum(Locked)
  let next_datum = make_datum(Shipped { tracking_hash: test_tracking })
  let tx =
    Transaction {
      ..placeholder,
      inputs: [make_escrow_input(datum)],
      outputs: [make_continuing_output(next_datum)],
      extra_signatories: [seller_pkh],
    }
      |> with_settings(False)
  run_escrow(datum, ConfirmShipment { tracking_hash: test_tracking }, tx)
}

test fail_confirm_shipment_empty_tracking_hash() fail {
  let datum = make_datum(Locked)
  let next_datum = make_datum(Shipped { tracking_hash: "" })
  let tx =
    Transaction {
      ..placeholder,
      inputs: [make_escrow_input(datum)],
      outputs: [make_continuing_output(next_datum)],
      extra_signatories: [agent_pkh],
    }
      |> with_settings(False)
  run_escrow(datum, ConfirmShipment { tracking_hash: "" }, tx)
}

test success_confirm_delivery() {
  let datum = make_datum(Shipped { tracking_hash: test_tracking })
  let tx =
    Transaction {
      ..placeholder,
      inputs: [make_escrow_input(datum)],
      outputs: [make_payout_output(seller_pkh, test_price)],
      extra_signatories: [buyer_pkh],
    }
      |> with_settings(False)
  run_escrow(datum, ConfirmDelivery, tx)
}

test fail_confirm_delivery_when_locked() fail {
  let datum = make_datum(Locked)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [make_escrow_input(datum)],
      outputs: [make_payout_output(seller_pkh, test_price)],
      extra_signatories: [buyer_pkh],
    }
      |> with_settings(False)
  run_escrow(datum, ConfirmDelivery, tx)
}

test fail_confirm_delivery_when_paused() fail {
  let datum = make_datum(Shipped { tracking_hash: test_tracking })
  let tx =
    Transaction {
      ..placeholder,
      inputs: [make_escrow_input(datum)],
      outputs: [make_payout_output(seller_pkh, test_price)],
      extra_signatories: [buyer_pkh],
    }
      |> with_settings(True)
  run_escrow(datum, ConfirmDelivery, tx)
}

test fail_confirm_delivery_unauthorized_buyer() fail {
  let datum = make_datum(Shipped { tracking_hash: test_tracking })
  let tx =
    Transaction {
      ..placeholder,
      inputs: [make_escrow_input(datum)],
      outputs: [make_payout_output(seller_pkh, test_price)],
      extra_signatories: [agent_pkh],
    }
      |> with_settings(False)
  run_escrow(datum, ConfirmDelivery, tx)
}

test success_refund_after_deadline() {
  let datum = make_datum(Locked)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [make_escrow_input(datum)],
      outputs: [make_payout_output(buyer_pkh, test_price)],
      extra_signatories: [buyer_pkh],
      validity_range: after_interval(test_deadline),
    }
      |> with_settings(True)
  run_escrow(datum, Refund, tx)
}

test fail_refund_before_deadline() fail {
  let datum = make_datum(Locked)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [make_escrow_input(datum)],
      outputs: [make_payout_output(buyer_pkh, test_price)],
      extra_signatories: [buyer_pkh],
      validity_range: after_interval(test_deadline - 100),
    }
      |> with_settings(False)
  run_escrow(datum, Refund, tx)
}

test fail_refund_when_already_shipped() fail {
  let datum = make_datum(Shipped { tracking_hash: test_tracking })
  let tx =
    Transaction {
      ..placeholder,
      inputs: [make_escrow_input(datum)],
      outputs: [make_payout_output(buyer_pkh, test_price)],
      extra_signatories: [buyer_pkh],
      validity_range: after_interval(test_deadline),
    }
      |> with_settings(False)
  run_escrow(datum, Refund, tx)
}
