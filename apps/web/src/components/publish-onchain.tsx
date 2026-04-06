import { useState } from "react";
import { useAccount, useConnect, useDisconnect, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { Button } from "@minesweeper/ui/components/button";
import { trpcClient } from "@/utils/trpc";
import { wagmiConfig, CONTRACT_ADDRESS, MINESWEEPER_STATE_ABI } from "@/lib/wagmi";
import { WagmiProvider } from "wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const queryClient = new QueryClient();

interface PublishOnchainProps {
  gameId: string;
  xp: number;
  isVictory: boolean;
}

function PublishOnchainInner({ gameId, xp, isVictory }: PublishOnchainProps) {
  const { address, isConnected } = useAccount();
  const { connect, connectors, isPending: isConnecting } = useConnect();
  const { disconnect } = useDisconnect();
  const { writeContract, data: txHash, isPending: isSending, error: writeError } = useWriteContract();
  const { isLoading: isConfirming, isSuccess: isConfirmed } = useWaitForTransactionReceipt({ hash: txHash });

  const [isFetchingPayload, setIsFetchingPayload] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handlePublish = async () => {
    if (!address) return;
    setError(null);
    setIsFetchingPayload(true);

    try {
      const payload = await trpcClient.game.getOnchainPayload.mutate({
        gameId,
        playerAddress: address,
      });

      writeContract({
        address: CONTRACT_ADDRESS,
        abi: MINESWEEPER_STATE_ABI,
        functionName: "publishResult",
        args: [
          payload.gameId as `0x${string}`,
          BigInt(payload.xpEarned),
          payload.won,
          payload.signature as `0x${string}`,
        ],
      });
    } catch (err: any) {
      setError(err?.message ?? "Failed to get signed payload from server");
    } finally {
      setIsFetchingPayload(false);
    }
  };

  if (isConfirmed) {
    return (
      <div className="onchain-result onchain-success">
        <span>✅ Published onchain!</span>
        {txHash && (
          <a
            href={`https://sepolia.etherscan.io/tx/${txHash}`}
            target="_blank"
            rel="noreferrer"
            className="tx-link"
          >
            View tx ↗
          </a>
        )}
      </div>
    );
  }

  if (!isConnected) {
    return (
      <div className="onchain-connect">
        <p className="onchain-label">Proof verified — publish your result onchain to earn XP</p>
        {connectors.map((connector) => (
          <Button
            key={connector.uid}
            onClick={() => connect({ connector })}
            disabled={isConnecting}
            className="connect-wallet-btn"
          >
            {isConnecting ? "Connecting..." : `Connect ${connector.name}`}
          </Button>
        ))}
      </div>
    );
  }

  return (
    <div className="onchain-panel">
      <div className="onchain-wallet">
        <span className="wallet-address">
          {address?.slice(0, 6)}...{address?.slice(-4)}
        </span>
        <button onClick={() => disconnect()} className="disconnect-btn">
          Disconnect
        </button>
      </div>

      <Button
        onClick={handlePublish}
        disabled={isFetchingPayload || isSending || isConfirming}
        className="publish-btn"
      >
        {isFetchingPayload
          ? "Signing..."
          : isSending
          ? "Confirm in wallet..."
          : isConfirming
          ? "Waiting for confirmation..."
          : `Publish ${xp} XP Onchain`}
      </Button>

      {(error || writeError) && (
        <p className="onchain-error">{error ?? writeError?.message}</p>
      )}
    </div>
  );
}

export default function PublishOnchain(props: PublishOnchainProps) {
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <PublishOnchainInner {...props} />
      </QueryClientProvider>
    </WagmiProvider>
  );
}
