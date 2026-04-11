import { useState, useCallback, useEffect } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useAccount, useConnect } from "wagmi";
import { trpc, trpcClient, type AppRouter } from "@/utils/trpc";

type GameOut = inferRouterOutputs<AppRouter>["game"];
import GameBoard from "@/components/game-board";
import GameStatus from "@/components/game-status";
import PublishOnchain from "@/components/publish-onchain";
import { Button } from "@minesweeper/ui/components/button";
import { toast } from "sonner";
import type { Route } from "./+types/_index";

const MINE_VALUE = 9;
const SAFE_CELLS = 71;

interface GameLogEntry {
  index: number;
  value: number;
}

export function meta({}: Route.MetaArgs) {
  return [
    { title: "zkMines: Verifiable Minesweeper" },
    {
      name: "description",
      content: "A cryptographically verifiable zkMines game powered by Zero-Knowledge proofs",
    },
  ];
}

export default function Home() {
  const { address, isConnected } = useAccount();
  const { connect, connectors, isPending: connectPending } = useConnect();

  const [gameId, setGameId] = useState<string | null>(null);
  const [merkleRoot, setMerkleRoot] = useState<string | null>(null);
  const [revealedCells, setRevealedCells] = useState<Map<number, number>>(new Map());
  const [flaggedCells, setFlaggedCells] = useState<Set<number>>(new Set());
  const [gameLog, setGameLog] = useState<GameLogEntry[]>([]);
  const [gameStatus, setGameStatus] = useState<"idle" | "playing" | "won" | "lost">("idle");
  const [xp, setXp] = useState(0);
  const [minePositions, setMinePositions] = useState<number[]>([]);
  const [proofStatus, setProofStatus] = useState<string | null>(null);
  const [isVictoryFinal, setIsVictoryFinal] = useState(false);
  /** Set after `endGame` succeeds so dev signing isn’t called before the session is FINISHED. */
  const [serverSessionResolved, setServerSessionResolved] = useState(false);

  const startGameMutation = useMutation({
    mutationFn: () => {
      if (!address) {
        throw new Error("Connect a wallet to start a game");
      }
      return trpcClient.game.startGame.mutate({ playerAddress: address });
    },
    onSuccess: (data: GameOut["startGame"]) => {
      setGameId(data.gameId);
      setMerkleRoot(data.merkleRoot);
      setRevealedCells(new Map());
      setFlaggedCells(new Set());
      setGameLog([]);
      setGameStatus("playing");
      setXp(0);
      setMinePositions([]);
      setProofStatus(null);
      setIsVictoryFinal(false);
      setServerSessionResolved(false);
    },
  });

  const revealCellMutation = useMutation({
    mutationFn: (input: { gameId: string; index: number }) =>
      trpcClient.game.revealCell.mutate(input),
    onSuccess: (data: GameOut["revealCell"]) => {
      setRevealedCells((prev) => {
        const next = new Map(prev);
        for (const cell of data.cells) {
          next.set(cell.index, cell.value);
        }
        return next;
      });

      setGameLog((prev) => {
        const existing = new Set(prev.map((e) => e.index));
        const newEntries = data.cells.filter((c: { index: number }) => !existing.has(c.index));
        return [...prev, ...newEntries];
      });

      if (data.gameOver) {
        if (data.isVictory) {
          setGameStatus("won");
        } else {
          setGameStatus("lost");
          setMinePositions(
            data.cells
              .filter((c: { value: number }) => c.value === MINE_VALUE)
              .map((c: { index: number }) => c.index),
          );
        }
      }
    },
  });

  const endGameMutation = useMutation({
    mutationFn: (input: { gameId: string; gameLog: GameLogEntry[] }) =>
      trpcClient.game.endGame.mutate(input),
    onSuccess: (data: GameOut["endGame"]) => {
      setXp(data.xp);
      setProofStatus(data.proofStatus);
      setIsVictoryFinal(data.isVictory);
      setServerSessionResolved(true);
    },
  });

  const getOnchainPayloadDev = useMutation({
    mutationFn: () => {
      if (!gameId || !address) {
        throw new Error("Missing game or wallet");
      }
      return trpcClient.game.getOnchainPayload.mutate({
        gameId,
        playerAddress: address,
      });
    },
    onSuccess: (data: GameOut["getOnchainPayload"]) => {
      toast.success("On-chain payload loaded — full object logged to console");
      console.log("[dev] game.getOnchainPayload", data);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "getOnchainPayload failed");
    },
  });

  const runningXP = Array.from(revealedCells.values()).reduce((sum, value) => {
    if (value === 0) return sum + 10;
    if (value >= 1 && value <= 8) return sum + value;
    return sum;
  }, 0);

  useEffect(() => {
    const safeRevealed = Array.from(revealedCells.values()).filter((v) => v !== MINE_VALUE).length;
    if (gameStatus === "playing" && safeRevealed >= SAFE_CELLS) {
      setGameStatus("won");
    }
  }, [revealedCells, gameStatus]);

  useEffect(() => {
    if ((gameStatus === "won" || gameStatus === "lost") && gameId && gameLog.length > 0) {
      endGameMutation.mutate({ gameId, gameLog });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameStatus]);

  const PROOF_TERMINAL = ["INCLUDED_IN_BLOCK", "FINALIZED", "AGGREGATED", "FAILED"];
  const isProofDone = proofStatus !== null && PROOF_TERMINAL.includes(proofStatus);
  const isProofVerified =
    (isProofDone && proofStatus !== "FAILED") || proofStatus === "SUBMITTED";

  const gameQuery = useQuery({
    ...trpc.game.getGame.queryOptions({ gameId: gameId ?? "" }),
    enabled: !!gameId && (gameStatus === "won" || gameStatus === "lost") && !isProofDone,
    refetchInterval: 5000,
  });

  useEffect(() => {
    const row = gameQuery.data as GameOut["getGame"] | undefined;
    if (!row) return;
    if (row.proofStatus && row.proofStatus !== proofStatus) {
      setProofStatus(row.proofStatus);
    }
    if ((gameStatus === "won" || gameStatus === "lost") && typeof row.xp === "number") {
      setXp(row.xp);
    }
    if ((gameStatus === "won" || gameStatus === "lost") && typeof row.isVictory === "boolean") {
      setIsVictoryFinal(row.isVictory);
    }
  }, [gameQuery.data, proofStatus, gameStatus]);

  const handleCellClick = useCallback(
    (index: number) => {
      if (!gameId || gameStatus !== "playing") return;
      revealCellMutation.mutate({ gameId, index });
    },
    [gameId, gameStatus, revealCellMutation],
  );

  const handleCellRightClick = useCallback((index: number) => {
    setFlaggedCells((prev) => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  }, []);

  const handleNewGame = useCallback(() => {
    startGameMutation.mutate();
  }, [startGameMutation]);

  return (
    <div className="game-page">
      <div className="game-container">
        <div className="game-header">
          <h1 className="game-title" id="game-title">
            <span className="title-icon">💣</span>
            zkMines
            <span className="title-badge">ZK</span>
          </h1>
          <p className="game-subtitle">Cryptographically Verifiable Fairness</p>
        </div>

        <div className="game-controls flex flex-wrap items-center gap-3">
          {!isConnected
            ? connectors.map((connector) => (
                <Button
                  key={connector.uid}
                  type="button"
                  onClick={() => connect({ connector })}
                  disabled={connectPending}
                  className="connect-wallet-btn-main new-game-btn"
                >
                  {connectPending ? "Connecting…" : `Connect ${connector.name}`}
                </Button>
              ))
            : null}
          {isConnected && address ? (
            <span className="text-sm text-muted-foreground font-mono" title={address}>
              {address.slice(0, 6)}…{address.slice(-4)}
            </span>
          ) : null}
          <Button
            id="new-game-btn"
            onClick={handleNewGame}
            disabled={startGameMutation.isPending || !isConnected || !address}
            className="new-game-btn"
          >
            {startGameMutation.isPending ? "Creating Board..." : "New Game"}
          </Button>
          {import.meta.env.DEV &&
          gameId &&
          address &&
          (gameStatus === "won" || gameStatus === "lost") &&
          serverSessionResolved ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-xs"
              disabled={getOnchainPayloadDev.isPending}
              onClick={() => getOnchainPayloadDev.mutate()}
            >
              {getOnchainPayloadDev.isPending ? "Fetching…" : "Fetch on-chain payload (dev)"}
            </Button>
          ) : null}
        </div>

        {merkleRoot && (
          <div className="merkle-display" id="merkle-root">
            <span className="merkle-label">🔐 Merkle Root</span>
            <code className="merkle-value">
              {merkleRoot.slice(0, 10)}...{merkleRoot.slice(-8)}
            </code>
          </div>
        )}

        <GameStatus
          gameId={gameId}
          status={gameStatus}
          xp={gameStatus === "won" || gameStatus === "lost" ? xp : runningXP}
          flagCount={flaggedCells.size}
          revealedCount={Array.from(revealedCells.values()).filter((v) => v !== MINE_VALUE).length}
          proofStatus={proofStatus}
        />

        <GameBoard
          gameId={gameId}
          revealedCells={revealedCells}
          flaggedCells={flaggedCells}
          gameOver={gameStatus === "won" || gameStatus === "lost"}
          isVictory={gameStatus === "won"}
          onCellClick={handleCellClick}
          onCellRightClick={handleCellRightClick}
          minePositions={minePositions}
        />

        {gameId && isProofVerified && (
          <PublishOnchain gameId={gameId} xp={xp} isVictory={isVictoryFinal} />
        )}

        <div className="game-footer">
          <p>9×9 Grid • 10 Mines • ZK-Proven Fair Play</p>
        </div>
      </div>
    </div>
  );
}
