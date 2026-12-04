import React, { FC, useCallback, useEffect, useMemo, useState } from "react";
import AccountBalanceWalletOutlinedIcon from "@mui/icons-material/AccountBalanceWalletOutlined";
import ArrowDownwardRoundedIcon from "@mui/icons-material/ArrowDownwardRounded";
import CheckCircleOutlineRoundedIcon from "@mui/icons-material/CheckCircleOutlineRounded";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import LockClockOutlinedIcon from "@mui/icons-material/LockClockOutlined";
import ArrowOutwardRoundedIcon from "@mui/icons-material/ArrowOutwardRounded";
import SwapHorizRoundedIcon from "@mui/icons-material/SwapHorizRounded";
import TrendingUpRoundedIcon from "@mui/icons-material/TrendingUpRounded";

import { connectWalletToCustomNetwork } from "../../functions/beacon";
import { useWallet } from "../../hooks/wallet";
import {
  loadStezSnapshot,
  quoteStezDeposit,
  quoteStezRedeem,
  StezSnapshot,
  stezUnderlyingValue,
  waitForStezOperation,
} from "./rpc";
import { isSnetAccount, resolveSnet, SnetNetwork } from "./network";
import { readableStezError, submitStezOperation } from "./transactions";
import { spendableSnetMutez, SNET_FEE_RESERVE_MUTEZ } from "./transfer";
import { SnetTransferDialog } from "./SnetTransferDialog";
import { SnetFaucetDrawer } from "./SnetFaucetDrawer";
import { PrimaryActionButton } from "../../components/ui/elements/PrimaryActionButton";
import { formatUnits, formatPositionXtz } from "./format";
import { PositionCell } from "./PositionCell";
import "./style.css";

type StezAction = "Stake" | "Redeem" | "Finalize";

const ZERO = BigInt(0);
const TOKEN_SCALE = BigInt(1_000_000);
export const STEZ_REFRESH_INTERVAL_MS = 15_000;

type TransactionStage =
  | "idle"
  | "requesting"
  | "submitted"
  | "confirmed"
  | "failed";

const shortAddress = (value?: string | null, front = 7, back = 5) => {
  if (!value) return "";
  return value.length > front + back + 1
    ? `${value.slice(0, front)}…${value.slice(-back)}`
    : value;
};

const parseUnits = (value: string) => {
  if (!value || !/^\d*(?:\.\d{0,6})?$/.test(value)) return ZERO;
  const [whole = "0", fraction = ""] = value.split(".");
  return (
    BigInt(whole || "0") * TOKEN_SCALE +
    BigInt((fraction + "000000").slice(0, 6))
  );
};

const formatRatio = (numerator: bigint | null, denominator: bigint | null) => {
  if (!numerator || !denominator) return "—";
  const precision = TOKEN_SCALE;
  const scaled = (numerator * precision) / denominator;
  return formatUnits(scaled, 6);
};

const statusCopy = (
  snapshot: StezSnapshot | null,
  loading: boolean,
  selectedNetwork: string,
  networkError: string | null
) => {
  if (loading) {
    return {
      title: "Loading sTEZ data",
      description:
        "TEZEX is connecting to Snet and checking its native sTEZ contract.",
    };
  }
  if (!snapshot) {
    return {
      title: "Unable to reach Snet",
      description:
        networkError ??
        "The Snet public RPC could not be reached. No cached or estimated values have been substituted.",
    };
  }
  if (snapshot.availability === "available") {
    return {
      title: `sTEZ is live on ${selectedNetwork}`,
      description: "Get testnet XTZ to test sTEZ here:",
    };
  }
  if (snapshot.availability === "disabled") {
    return {
      title: `sTEZ is not active on ${selectedNetwork}`,
      description:
        "The selected network includes the sTEZ protocol code, but native sTEZ contracts are not enabled. No balances, rates, or transaction controls are shown.",
    };
  }
  if (snapshot.availability === "unsupported") {
    return {
      title: `sTEZ is not supported on ${selectedNetwork}`,
      description:
        "The selected network does not expose a compatible sTEZ implementation. No balances, rates, or transaction controls are shown.",
    };
  }
  return {
    title: "Unable to load sTEZ data",
    description:
      "TEZEX could not verify the sTEZ contract or read its current state from the selected network. No cached or estimated values have been substituted.",
  };
};

export const Stez: FC = () => {
  const wallet = useWallet();
  const selectedNetwork = "Snet";
  const [snet, setSnet] = useState<SnetNetwork | null>(null);
  const [snapshot, setSnapshot] = useState<StezSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [networkError, setNetworkError] = useState<string | null>(null);
  const [walletReady, setWalletReady] = useState(false);
  const [activeAction, setActiveAction] = useState<StezAction>("Stake");
  const [amount, setAmount] = useState("");
  const [transactionStage, setTransactionStage] =
    useState<TransactionStage>("idle");
  const [transactionMessage, setTransactionMessage] = useState("");
  const [operationHash, setOperationHash] = useState("");
  const [transferOpen, setTransferOpen] = useState(false);
  const [faucetOpen, setFaucetOpen] = useState(false);
  const closeFaucet = useCallback(() => setFaucetOpen(false), []);

  useEffect(() => {
    const controller = new AbortController();
    let activeSnet: SnetNetwork | null = null;
    let refreshPending = false;
    setLoading(true);
    setSnapshot(null);
    setNetworkError(null);
    setAmount("");

    const refresh = async () => {
      if (refreshPending || controller.signal.aborted) return;
      refreshPending = true;

      try {
        const nextSnet = activeSnet ?? (await resolveSnet());
        activeSnet = nextSnet;
        if (!controller.signal.aborted) setSnet(nextSnet);
        const nextSnapshot = await loadStezSnapshot(
          nextSnet.info,
          wallet.address,
          controller.signal
        );
        if (!controller.signal.aborted) {
          setSnapshot(nextSnapshot);
          setNetworkError(null);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          console.error("Unable to load sTEZ state", error);
          setNetworkError(readableStezError(error));
        }
      } finally {
        refreshPending = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };

    void refresh();
    const intervalId = window.setInterval(
      refreshWhenVisible,
      STEZ_REFRESH_INTERVAL_MS
    );
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);

    return () => {
      controller.abort();
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [wallet.address]);

  useEffect(() => {
    let mounted = true;

    if (!wallet.client || !snet) {
      setWalletReady(false);
      return () => {
        mounted = false;
      };
    }

    wallet.client
      .getActiveAccount()
      .then((account) => {
        if (mounted) setWalletReady(isSnetAccount(account, snet));
      })
      .catch(() => {
        if (mounted) setWalletReady(false);
      });

    return () => {
      mounted = false;
    };
  }, [wallet.client, snet]);

  const available = snapshot?.availability === "available";
  const walletConnected =
    wallet.isWalletConnected && walletReady && Boolean(wallet.address);
  const rate = formatRatio(
    snapshot?.rateNumeratorMutez ?? null,
    snapshot?.rateDenominatorTokenUnits ?? null
  );
  const walletUnderlying =
    available &&
    snapshot.walletStezUnits !== null &&
    snapshot.rateNumeratorMutez &&
    snapshot.rateDenominatorTokenUnits
      ? stezUnderlyingValue(
          snapshot.walletStezUnits,
          snapshot.rateNumeratorMutez,
          snapshot.rateDenominatorTokenUnits
        )
      : null;
  const walletNetStakingRewards =
    walletUnderlying !== null && snapshot?.walletStezUnits != null
      ? walletUnderlying - snapshot.walletStezUnits
      : null;
  const walletCombinedXtzValue =
    available && snapshot.walletXtzMutez !== null && walletUnderlying !== null
      ? snapshot.walletXtzMutez +
        walletUnderlying +
        (snapshot.redeemedFrozenMutez ?? ZERO) +
        (snapshot.redeemedFinalizableMutez ?? ZERO)
      : null;
  const hasRedemptionStatus =
    walletConnected &&
    ((snapshot?.redeemedFrozenMutez ?? ZERO) > ZERO ||
      (snapshot?.redeemedFinalizableMutez ?? ZERO) > ZERO);
  const inputUnits = parseUnits(amount);
  const quotedOutput = useMemo(() => {
    if (
      !available ||
      inputUnits <= ZERO ||
      !snapshot?.rateNumeratorMutez ||
      !snapshot.rateDenominatorTokenUnits ||
      activeAction === "Finalize"
    ) {
      return null;
    }
    return activeAction === "Stake"
      ? quoteStezDeposit(
          inputUnits,
          snapshot.rateNumeratorMutez,
          snapshot.rateDenominatorTokenUnits
        )
      : quoteStezRedeem(
          inputUnits,
          snapshot.rateNumeratorMutez,
          snapshot.rateDenominatorTokenUnits
        );
  }, [activeAction, available, inputUnits, snapshot]);
  const hasTestXtz = Boolean(
    walletConnected &&
      snapshot?.walletXtzMutez !== null &&
      snapshot?.walletXtzMutez !== undefined &&
      snapshot.walletXtzMutez > ZERO
  );
  const copy = statusCopy(snapshot, loading, selectedNetwork, networkError);

  const connect = useCallback(async () => {
    const activeSnet = snet ?? (await resolveSnet());
    setSnet(activeSnet);
    await connectWalletToCustomNetwork(wallet, {
      name: activeSnet.name,
      rpcUrl: activeSnet.rpcUrl,
      chainId: activeSnet.chainId,
    });
  }, [wallet, snet]);

  const balance =
    activeAction === "Stake"
      ? snapshot?.walletXtzMutez
      : snapshot?.walletStezUnits;
  const maximum =
    activeAction === "Stake" && balance != null
      ? spendableSnetMutez(balance)
      : balance;
  const operationPending =
    transactionStage === "requesting" || transactionStage === "submitted";
  let amountError = "";
  if (walletConnected && balance != null && inputUnits > ZERO) {
    if (activeAction === "Stake" && inputUnits >= balance) {
      amountError =
        "Enter a smaller amount so your wallet can pay the network fee.";
    } else if (activeAction === "Redeem" && inputUnits > balance) {
      amountError = "The amount exceeds your sTEZ balance.";
    }
  }

  const editAmount = (value: string) => {
    setAmount(value);
    setTransactionStage("idle");
    setTransactionMessage("");
    setOperationHash("");
  };

  const actionButtonCopy = () => {
    if (!walletConnected) return "CONNECT WALLET TO SNET";
    if (transactionStage === "requesting") return "CONFIRM IN WALLET";
    if (transactionStage === "submitted") return "CONFIRMING ON SNET";
    if (transactionStage === "confirmed") return "CONFIRMED";
    if (
      activeAction === "Finalize" &&
      (!snapshot?.redeemedFinalizableMutez ||
        snapshot.redeemedFinalizableMutez <= ZERO)
    ) {
      return "NOTHING READY TO FINALIZE";
    }
    if (available && activeAction !== "Finalize" && inputUnits <= ZERO) {
      return "ENTER AN AMOUNT";
    }
    if (activeAction === "Stake") return "STAKE XTZ";
    if (activeAction === "Redeem") return "REDEEM sTEZ";
    return "FINALIZE AND CLAIM XTZ";
  };

  const executeAction = useCallback(async () => {
    if (!walletConnected) {
      await connect();
      return;
    }
    if (!wallet.client || !wallet.address || !snet || !snapshot?.contractHash) {
      return;
    }

    setTransactionStage("requesting");
    setTransactionMessage("Review and approve the operation in your wallet.");
    setOperationHash("");

    try {
      const hash = await submitStezOperation(wallet.client, {
        action: activeAction,
        amountUnits: inputUnits,
        contractHash: snapshot.contractHash,
        redeemer: wallet.address,
      });
      setOperationHash(hash);
      setTransactionStage("submitted");
      setTransactionMessage(
        "Operation submitted. Waiting for Snet confirmation."
      );
      await waitForStezOperation(snapshot.endpoint, hash);
      const refreshed = await loadStezSnapshot(snet.info, wallet.address);
      setSnapshot(refreshed);
      setAmount("");
      setTransactionStage("confirmed");
      setTransactionMessage("Operation confirmed on Snet.");
    } catch (error) {
      setTransactionStage("failed");
      setTransactionMessage(readableStezError(error));
    }
  }, [
    activeAction,
    connect,
    inputUnits,
    snapshot,
    wallet.address,
    wallet.client,
    walletConnected,
    snet,
  ]);

  const actionDisabled =
    operationPending ||
    Boolean(amountError) ||
    transactionStage === "confirmed" ||
    (walletConnected &&
      (!available ||
        (activeAction === "Finalize"
          ? !snapshot?.redeemedFinalizableMutez ||
            snapshot.redeemedFinalizableMutez <= ZERO
          : inputUnits <= ZERO)));

  return (
    <main className="stez-page">
      <section className="stez-hero" aria-labelledby="stez-title">
        <div>
          <span className="stez-eyebrow">PROTOCOL-NATIVE LIQUID STAKING</span>
          <h1 id="stez-title">Stake tez, stay liquid.</h1>
          <p>
            sTEZ is Tezos’ protocol-native liquid staking token. Stake XTZ to
            receive sTEZ, a token you can hold, transfer, or use in supported
            applications while its backing XTZ earns staking rewards. The
            protocol automatically assigns the pool’s staking power across
            participating bakers, so you do not need to choose one.
          </p>
        </div>
        <div className="stez-rate-summary">
          <strong>1 sTEZ = {rate} XTZ</strong>
          <span>Current protocol redemption rate</span>
        </div>
      </section>

      <section
        className={`stez-availability is-${
          loading ? "checking" : snapshot?.availability ?? "unreachable"
        }`}
        aria-live="polite"
      >
        <span className="stez-availability__signal" aria-hidden="true" />
        <div>
          <strong>{copy.title}</strong>
          <p>{copy.description}</p>
        </div>
        {snet && (
          <div className="stez-availability__actions">
            <button type="button" onClick={() => setTransferOpen(true)}>
              SEND SNET XTZ
            </button>
            <button
              type="button"
              className="stez-availability__faucet-button"
              onClick={(event) => {
                // Safari does not always focus a button when it is tapped.
                event.currentTarget.focus({ preventScroll: true });
                setFaucetOpen(true);
              }}
              aria-label={`Get${hasTestXtz ? " more" : ""} Snet test XTZ`}
            >
              {hasTestXtz ? "GET MORE SNET TEST XTZ" : "GET SNET TEST XTZ"}
            </button>
          </div>
        )}
      </section>

      <div className="stez-workspace">
        <section
          className="stez-panel stez-workspace__position"
          aria-labelledby="stez-position-title"
        >
          <header className="stez-panel__head">
            <h2 id="stez-position-title">YOUR POSITION</h2>
            <span>
              {walletConnected
                ? shortAddress(wallet.address)
                : "Wallet not connected"}
            </span>
          </header>
          <div
            className={`stez-position-grid${
              hasRedemptionStatus ? " has-redemption-status" : ""
            }`}
            aria-live="polite"
          >
            <PositionCell
              label="Wallet XTZ"
              value={
                walletConnected
                  ? formatUnits(snapshot?.walletXtzMutez ?? null, 4)
                  : "—"
              }
              note={walletConnected ? "Spendable now" : "Connect to view"}
              icon={<AccountBalanceWalletOutlinedIcon />}
            />
            <PositionCell
              label="sTEZ Balance"
              value={
                walletConnected
                  ? formatUnits(snapshot?.walletStezUnits ?? null)
                  : "—"
              }
              note={
                walletConnected ? "Liquid and transferable" : "Connect to view"
              }
              icon={<AccountBalanceWalletOutlinedIcon />}
            />
            <PositionCell
              label="Current redemption value"
              {...formatPositionXtz(walletConnected ? walletUnderlying : null)}
              note={
                walletConnected
                  ? "XTZ represented by your sTEZ at the current protocol rate"
                  : "Connect to view"
              }
              icon={<SwapHorizRoundedIcon />}
            />
            <PositionCell
              label="Net staking rewards"
              value={
                walletConnected ? formatUnits(walletNetStakingRewards) : "—"
              }
              note={
                walletConnected
                  ? "XTZ gained through the protocol rate, net of fees and slashing"
                  : "Connect to view"
              }
              positive={Boolean(
                walletNetStakingRewards && walletNetStakingRewards > ZERO
              )}
              icon={<TrendingUpRoundedIcon />}
            />
            <PositionCell
              label="Combined XTZ value"
              {...formatPositionXtz(
                walletConnected ? walletCombinedXtzValue : null
              )}
              note={
                walletConnected
                  ? "Wallet XTZ, current sTEZ value, and XTZ in redemption"
                  : "Connect to view"
              }
              icon={<AccountBalanceWalletOutlinedIcon />}
            />
            {hasRedemptionStatus && (
              <>
                <PositionCell
                  label="Redemption in progress"
                  value={formatUnits(snapshot?.redeemedFrozenMutez ?? null)}
                  note="You can claim this tez after the redemption period ends."
                  icon={<LockClockOutlinedIcon />}
                />
                <PositionCell
                  label="Claimable XTZ"
                  value={formatUnits(
                    snapshot?.redeemedFinalizableMutez ?? null
                  )}
                  note="Finalize to make this XTZ spendable."
                  positive={Boolean(snapshot?.redeemedFinalizableMutez)}
                  icon={<CheckCircleOutlineRoundedIcon />}
                />
              </>
            )}
          </div>
        </section>

        <section
          className="stez-panel stez-workspace__action"
          aria-labelledby="stez-actions-title"
        >
          <header className="stez-panel__head stez-panel__head--actions">
            <h2 id="stez-actions-title" className="stez-sr-only">
              sTEZ actions
            </h2>
            <div
              className="stez-action-tabs"
              role="tablist"
              aria-label="sTEZ action"
            >
              {(["Stake", "Redeem", "Finalize"] as StezAction[]).map(
                (action) => (
                  <button
                    key={action}
                    type="button"
                    role="tab"
                    disabled={operationPending}
                    aria-selected={activeAction === action}
                    className={
                      activeAction === action ? "is-active" : undefined
                    }
                    onClick={() => {
                      setActiveAction(action);
                      editAmount("");
                    }}
                  >
                    {action}
                  </button>
                )
              )}
            </div>
            <span>
              {selectedNetwork}
              {snapshot?.blockLevel
                ? ` · block ${snapshot.blockLevel.toLocaleString("en-US")}`
                : ""}
            </span>
          </header>

          <div className="stez-action-body" role="tabpanel">
            {activeAction === "Finalize" ? (
              <>
                <div className="stez-amount-field">
                  <span className="stez-field-label">CLAIMABLE XTZ</span>
                  <div className="stez-amount-field__value">
                    <strong>
                      {formatUnits(snapshot?.redeemedFinalizableMutez ?? null)}
                    </strong>
                    <span>XTZ</span>
                  </div>
                </div>
                <div className="stez-action-meta">
                  <span>
                    Still pending:{" "}
                    {formatUnits(snapshot?.redeemedFrozenMutez ?? null)} XTZ
                  </span>
                  <span>Finalization releases all matured redemptions</span>
                </div>
              </>
            ) : (
              <>
                <div className="stez-amount-field">
                  <div className="stez-amount-field__topline">
                    <label htmlFor="stez-action-amount">
                      {activeAction === "Stake"
                        ? "AMOUNT TO STAKE"
                        : "AMOUNT TO REDEEM"}
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        editAmount(
                          formatUnits(maximum ?? null).replace(/,/g, "")
                        )
                      }
                      disabled={
                        !walletConnected ||
                        !available ||
                        operationPending ||
                        maximum == null ||
                        maximum <= ZERO
                      }
                    >
                      MAX {formatUnits(maximum ?? null)}
                    </button>
                  </div>
                  <div className="stez-amount-field__input">
                    <input
                      id="stez-action-amount"
                      inputMode="decimal"
                      placeholder="0.0"
                      value={amount}
                      disabled={!available || operationPending}
                      aria-invalid={Boolean(amountError)}
                      aria-describedby={
                        amountError ? "stez-amount-error" : undefined
                      }
                      onChange={(event) => {
                        if (/^\d*(?:\.\d{0,6})?$/.test(event.target.value)) {
                          editAmount(event.target.value);
                        }
                      }}
                    />
                    <span>{activeAction === "Stake" ? "XTZ" : "sTEZ"}</span>
                  </div>
                </div>

                {amountError ? (
                  <p
                    id="stez-amount-error"
                    role="alert"
                    className="stez-action-meta"
                  >
                    {amountError}
                  </p>
                ) : activeAction === "Stake" && walletConnected && available ? (
                  <p className="stez-action-meta">
                    Max keeps up to {formatUnits(SNET_FEE_RESERVE_MUTEZ)} XTZ in
                    your wallet for network fees.
                  </p>
                ) : null}
                <ArrowDownwardRoundedIcon className="stez-conversion-arrow" />

                <div className="stez-amount-field">
                  <span className="stez-field-label">
                    {activeAction === "Stake"
                      ? "ESTIMATED sTEZ"
                      : "ESTIMATED XTZ"}
                  </span>
                  <div className="stez-amount-field__value">
                    <strong>{formatUnits(quotedOutput)}</strong>
                    <span>{activeAction === "Stake" ? "sTEZ" : "XTZ"}</span>
                  </div>
                </div>
              </>
            )}

            <PrimaryActionButton
              type="button"
              className="stez-primary-action"
              sx={{ marginTop: "18px" }}
              disabled={actionDisabled}
              aria-busy={
                transactionStage === "requesting" ||
                transactionStage === "submitted"
              }
              onClick={executeAction}
            >
              {actionButtonCopy()}
            </PrimaryActionButton>

            {transactionStage !== "idle" && (
              <div
                className={`stez-transaction-status is-${transactionStage}`}
                role={transactionStage === "failed" ? "alert" : "status"}
              >
                <span>{transactionMessage}</span>
                {operationHash && <code>{operationHash}</code>}
              </div>
            )}

            <div className="stez-action-explanation">
              <InfoOutlinedIcon aria-hidden="true" />
              {activeAction === "Stake" && (
                <p>
                  When you deposit tez into the protocol’s shared staking pool,
                  you receive sTEZ at the current exchange rate. The protocol
                  allocates the pool’s staking power across participating
                  bakers. You can transfer your sTEZ while the underlying tez
                  remains staked.
                </p>
              )}
              {activeAction === "Redeem" && (
                <p>
                  When you redeem sTEZ, the protocol burns those tokens and
                  freezes the corresponding tez for the redemption period. Once
                  that period ends, you can claim your tez in the{" "}
                  <strong>Finalize</strong> tab. When your claim succeeds, you
                  can spend the tez in your account.
                </p>
              )}
              {activeAction === "Finalize" && (
                <p>
                  Finalizing makes all your claimable tez available to spend in
                  your account. Anyone can submit this transaction on your
                  behalf. The protocol always credits the account that redeemed
                  the sTEZ.
                </p>
              )}
            </div>
          </div>
        </section>

        <details className="stez-protocol-details stez-workspace__details">
          <summary>PROTOCOL DETAILS</summary>
          <div>
            <dl>
              <dt>Network / chain ID</dt>
              <dd>
                {selectedNetwork} ·{" "}
                {shortAddress(snapshot?.chainId || snet?.chainId, 10, 6)}
              </dd>
              <dt>Protocol</dt>
              <dd>{snapshot?.protocolHash || "Not resolved"}</dd>
              <dt>Native contract</dt>
              <dd>
                {shortAddress(snapshot?.contractHash, 10, 8) ||
                  "Not created on this network"}
              </dd>
              <dt>Snapshot block</dt>
              <dd>
                {snapshot?.blockLevel
                  ? snapshot.blockLevel.toLocaleString("en-US")
                  : "Not resolved"}
              </dd>
              <dt>Total sTEZ supply</dt>
              <dd>{formatUnits(snapshot?.totalSupplyUnits ?? null)}</dd>
              <dt>Total XTZ backing</dt>
              <dd>{formatUnits(snapshot?.totalBackingMutez ?? null)}</dd>
            </dl>
            <p>
              All values are read directly from the selected Tezos network at
              the displayed block. TEZEX does not substitute cached rates,
              guessed values, or hardcoded contract data when sTEZ cannot be
              verified.
            </p>
          </div>
        </details>

        <section
          className="stez-panel stez-workspace__rate"
          aria-labelledby="stez-rate-history-title"
        >
          <header className="stez-panel__head">
            <h2 id="stez-rate-history-title">RATE HISTORY</h2>
            <span>
              Block {snapshot?.blockLevel.toLocaleString("en-US") ?? "—"}
            </span>
          </header>
          <div className="stez-rate-panel">
            <div className="stez-rate-panel__current">
              <span className="stez-field-label">CURRENT RATE</span>
              <strong>
                1 sTEZ <span>=</span> {rate} XTZ
              </strong>
              <small>
                Rewards and slashing change the XTZ value represented by each
                sTEZ; they do not change the number of sTEZ in your wallet.
              </small>
            </div>
            <div className="stez-rate-panel__empty">
              <div>
                <strong>NO HISTORY YET</strong>
                <p>
                  Historical rates will appear after TEZEX has indexed enough
                  Snet observations. No projected returns are substituted.
                </p>
              </div>
            </div>
          </div>
        </section>

        <details className="stez-baker-guide stez-workspace__baker">
          <summary>
            <span>RUN A BAKER ON SNET</span>
          </summary>
          <div className="stez-baker-guide__body">
            <p className="stez-baker-guide__intro">
              Run a funded Snet baker, then opt it into the protocol’s sTEZ pool
              so it can receive a share of the pool’s staking power.
            </p>
            <ol className="stez-baker-guide__steps">
              <li>
                <span>01</span>
                <div>
                  <strong>RUN AND FUND A SNET BAKER</strong>
                  <p>
                    Follow the official Snet setup guide using a dedicated
                    testnet key. Register it as a delegate and stake at least
                    6,000 test XTZ.
                  </p>
                  <code>octez-client register key mybaker as delegate</code>
                  <code>octez-client stake 6000 for mybaker</code>
                </div>
              </li>
              <li>
                <span>02</span>
                <div>
                  <strong>OPT THE BAKER INTO sTEZ</strong>
                  <p>
                    Set the baker’s fee in millionths and declare how much sTEZ
                    staking capacity it will accept.
                  </p>
                  <code>
                    octez-client stez register key mybaker as delegate with
                    initial fee &lt;fee&gt; and capacity &lt;capacity&gt;
                  </code>
                </div>
              </li>
              <li>
                <span>03</span>
                <div>
                  <strong>KEEP THE BAKER AND DAL NODE ONLINE</strong>
                  <p>
                    The baker becomes eligible after the protocol delay. Never
                    run two baking daemons with the same key; doing so risks
                    double signing.
                  </p>
                </div>
              </li>
            </ol>
            <div className="stez-baker-guide__links">
              <a
                href="https://teztnets.com/snet-about"
                target="_blank"
                rel="noreferrer"
              >
                SNET SETUP GUIDE
                <ArrowOutwardRoundedIcon aria-hidden="true" />
              </a>
              <a
                href="https://octez.tezos.com/docs/ushuaia2/stez.html"
                target="_blank"
                rel="noreferrer"
              >
                sTEZ BAKER DOCUMENTATION
                <ArrowOutwardRoundedIcon aria-hidden="true" />
              </a>
            </div>
          </div>
        </details>
      </div>

      {snet && (
        <SnetFaucetDrawer
          open={faucetOpen}
          apiUrl={snet.faucetApiUrl}
          initialAddress={wallet.address}
          onClose={closeFaucet}
        />
      )}

      {snet && (
        <SnetTransferDialog
          open={transferOpen}
          network={snet}
          connected={walletConnected}
          address={wallet.address}
          balanceMutez={snapshot?.walletXtzMutez ?? null}
          client={wallet.client}
          onClose={() => setTransferOpen(false)}
          onConnect={connect}
          onConfirmed={async () => {
            if (!wallet.address) return;
            const refreshed = await loadStezSnapshot(snet.info, wallet.address);
            setSnapshot(refreshed);
          }}
        />
      )}
    </main>
  );
};

export default Stez;
