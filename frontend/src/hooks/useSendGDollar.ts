import { useCallback, useRef, useState } from "react";
import { encodeFunctionData, erc20Abi, toHex } from "viem";
import { useWriteContract } from "wagmi";
import { useAuth } from "../auth/AuthContext";
import { useSigner } from "./useSigner";
import { useContractAddress, useContractPublicClient } from "./useContractData";
import { useNoGas } from "../contexts/NoGasContext";
import { isInsufficientGasError } from "../lib/gasError";
import { classifyTxError } from "../lib/txErrors";
import { markSentTo } from "../lib/sendGDollar";
import { G_DOLLAR_ADDRESS, TARGET_CHAIN } from "../lib/constants";

export type SendStatus =
  | { phase: "idle" }
  | { phase: "signing" }
  | { phase: "confirming"; hash: `0x${string}` }
  | { phase: "done"; hash: `0x${string}`; to: `0x${string}`; amountWei: bigint }
  | { phase: "error"; message: string; hash?: `0x${string}` };

/** What a transfer needs from the app: the player's wallet, the Celo client and the gas top-up. */
export type SendDeps = {
  address: `0x${string}` | undefined;
  publicClient: ReturnType<typeof useContractPublicClient> | undefined;
  authType: ReturnType<typeof useAuth>["authType"];
  signer: unknown;
  writeContractAsync: ReturnType<typeof useWriteContract>["writeContractAsync"];
  triggerNoGas: () => void;
};

/**
 * One G$ transfer, start to finish, reporting each step through `setStatus`. Returns true once
 * it's confirmed on-chain. Email (Magic) wallets have no wagmi connection, so they send through
 * the game's signer with eth_sendTransaction (the same shape as Shop purchases); browser wallets
 * use wagmi.
 */
export async function transferG(
  deps: SendDeps,
  to: `0x${string}`,
  amountWei: bigint,
  setStatus: (status: SendStatus) => void,
): Promise<boolean> {
  const { address, publicClient, authType, signer, writeContractAsync, triggerNoGas } = deps;
  if (!address || !publicClient) {
    setStatus({ phase: "error", message: "Your wallet is still connecting. Please wait a moment and try again." });
    return false;
  }
  setStatus({ phase: "signing" });
  const data = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amountWei] });
  let hash: `0x${string}`;
  try {
    if (authType === "magic") {
      if (!signer) throw new Error("Your wallet is still connecting. Please wait a moment and try again.");
      // Estimating first surfaces a failure (e.g. not enough G$) before the wallet is asked.
      const [gas, gasPrice] = await Promise.all([
        publicClient.estimateGas({ account: address, to: G_DOLLAR_ADDRESS, data }),
        publicClient.getGasPrice(),
      ]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      hash = (await (signer as any).request({
        method: "eth_sendTransaction",
        params: [{ from: address, to: G_DOLLAR_ADDRESS, data, gas: toHex((gas * 12n) / 10n), gasPrice: toHex((gasPrice * 12n) / 10n) }],
      })) as `0x${string}`;
    } else {
      hash = await writeContractAsync({
        address: G_DOLLAR_ADDRESS, abi: erc20Abi, functionName: "transfer", args: [to, amountWei], chainId: TARGET_CHAIN.id,
      });
    }
  } catch (e) {
    if (isInsufficientGasError(e)) {
      triggerNoGas();
      setStatus({ phase: "error", message: "You need a little CELO to pay the network fee. Top up, then try again." });
    } else if (classifyTxError(e) === "user_rejected") {
      setStatus({ phase: "idle" });
    } else {
      const msg = e instanceof Error ? e.message : String(e);
      setStatus({ phase: "error", message: /chain|network/i.test(msg) ? "Switch your wallet to the Celo network, then try again." : "The transfer couldn't be sent. Nothing left your wallet. Please try again." });
    }
    return false;
  }

  setStatus({ phase: "confirming", hash });
  try {
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (receipt.status !== "success") {
      setStatus({ phase: "error", hash, message: "The transfer failed on-chain, so no G$ was sent. You can check it on Celoscan." });
      return false;
    }
  } catch {
    // Sent but not seen yet: never suggest sending again, which could pay twice.
    setStatus({ phase: "error", hash, message: "The transfer was sent but hasn't confirmed yet. Check it on Celoscan before trying again." });
    return false;
  }
  markSentTo(to);
  // The done state keeps what was sent, so the confirmation shows the transfer itself, not the form.
  setStatus({ phase: "done", hash, to, amountWei });
  window.dispatchEvent(new Event("gdBalanceChanged"));
  return true;
}

/** Sends G$ from the player's wallet to another address: a plain ERC-20 transfer on Celo. */
export function useSendGDollar() {
  const address = useContractAddress();
  const publicClient = useContractPublicClient();
  const { authType } = useAuth();
  const { signer } = useSigner();
  const { writeContractAsync } = useWriteContract();
  const { triggerNoGas } = useNoGas();
  const [status, setStatus] = useState<SendStatus>({ phase: "idle" });
  // Taken synchronously at the very start of send(), before anything is awaited, so a second
  // click or a double tap that lands before React re-renders the disabled button sends nothing.
  const sending = useRef(false);

  const reset = useCallback(() => setStatus({ phase: "idle" }), []);

  const send = useCallback(
    async (to: `0x${string}`, amountWei: bigint): Promise<boolean> => {
      if (sending.current) return false;
      sending.current = true;
      try {
        return await transferG({ address, publicClient, authType, signer, writeContractAsync, triggerNoGas }, to, amountWei, setStatus);
      } finally {
        sending.current = false;
      }
    },
    [address, publicClient, authType, signer, writeContractAsync, triggerNoGas]
  );

  return { send, status, reset };
}
