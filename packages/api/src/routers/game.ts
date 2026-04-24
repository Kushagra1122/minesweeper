import { z } from "zod";
import { publicProcedure, router } from "../index";
import { TRPCError } from "@trpc/server";
import prisma from "@minesweeper/db";
import { env } from "@minesweeper/env/server";
import axios, { isAxiosError } from "axios";
import {
  generateBoard,
  getCascade,
  calculateXP,
  validateGameLog,
  MINE_VALUE,
  SAFE_CELLS,
  type RevealedCell,
  type GameLogEntry,
} from "../lib/game";
import { enqueueProof } from "../lib/proofQueue";
import { syncKurierJobToDatabase, verificationStatusNeedsKurierPull } from "../lib/kurierSync";
import { resolveSession } from "../lib/resolveSession";
import { sessionUuidToGameIdBytes32, signGameResult } from "../lib/signGameResult";

const ethAddressSchema = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

async function loadSingleSessionPlayer(sessionId: string) {
  const rows = await prisma.sessionPlayer.findMany({
    where: { sessionId },
  });
  if (rows.length !== 1) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Expected exactly one SessionPlayer for this session",
    });
  }
  return rows[0]!;
}

export const gameRouter = router({
  // -----------------------------------------------------------------------
  // START GAME — Phase 1: The Commitment
  // -----------------------------------------------------------------------
  startGame: publicProcedure
    .input(
      z.object({
        playerAddress: ethAddressSchema,
      }),
    )
    .mutation(async ({ input }) => {
      const addressLower = input.playerAddress.toLowerCase();

      let seed: string;
      try {
        const seedResponse = await axios.post(
          `${env.KURIER_URL}/random-hash/${env.KURIER_API}`,
          {},
        );
        seed = seedResponse.data.hash;
        if (seed) {
          console.log(`[Game] Seed: ${seed}`);
        }
      } catch (err) {
        if (isAxiosError(err)) {
          console.error(
            "[Game] Kurier random-hash failed:",
            err.response?.status,
            err.response?.data ?? err.message,
          );
        } else {
          console.error("[Game] Kurier random-hash failed:", err);
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to fetch seed from Kurier",
        });
      }

      const { grid, merkleRoot } = await generateBoard(seed);

      const game = await prisma.game.findUniqueOrThrow({
        where: { name: "minesweeper" },
      });

      const circuit = await prisma.circuit.findFirstOrThrow({
        where: { gameId: game.id, circuitName: "initialize_board" },
      });

      const session = await prisma.$transaction(async (tx) => {
        await tx.player.upsert({
          where: { id: addressLower },
          create: { id: addressLower },
          update: {},
        });

        return tx.gameSession.create({
          data: {
            gameId: game.id,
            status: "STARTED",
            sessionPlayers: {
              create: {
                playerAddress: addressLower,
                xp: 0,
                isWinner: false,
              },
            },
            minesweeperSession: {
              create: {
                seed,
                merkleRoot,
                cells: grid.map((cell: { index: string; value: string; salt: string }) => ({
                  index: Number(cell.index),
                  value: Number(cell.value),
                  salt: cell.salt,
                })),
              },
            },
          },
        });
      });

      console.log(
        `[Game] Created game session ${session.id} with root ${merkleRoot.slice(0, 16)}...`,
      );

      await enqueueProof({
        type: "INIT_BOARD",
        sessionId: session.id,
        gameId: game.id,
        circuitId: circuit.id,
        seed,
        merkleRoot,
      });

      return {
        gameId: session.id,
        merkleRoot,
      };
    }),

  // -----------------------------------------------------------------------
  // REVEAL CELL — Phase 2: Optimistic Gameplay
  // -----------------------------------------------------------------------
  revealCell: publicProcedure
    .input(
      z.object({
        gameId: z.uuid(),
        index: z.number().int().min(0).max(80),
      }),
    )
    .mutation(async ({ input }) => {
      const { gameId, index } = input;

      const session = await prisma.gameSession.findUnique({
        where: { id: gameId },
        include: { minesweeperSession: true },
      });

      if (!session || !session.minesweeperSession) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Game session not found" });
      }
      if (session.status !== "IN_PROGRESS" && session.status !== "STARTED") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Game is already ${session.status}`,
        });
      }

      if (session.status === "STARTED") {
        await prisma.gameSession.update({
          where: { id: session.id },
          data: { status: "IN_PROGRESS" },
        });
      }

      const cells = session.minesweeperSession.cells as {
        index: number;
        value: number;
        salt: string;
      }[];

      const cell = cells.find((c) => c.index === index);
      if (!cell) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Cell ${index} not found`,
        });
      }

      const gridForCascade = cells
        .sort((a, b) => a.index - b.index)
        .map((c) => ({
          index: c.index.toString(),
          value: c.value.toString(),
          salt: c.salt,
        }));

      if (cell.value === MINE_VALUE) {
        // Do not resolve here — endGame (called immediately by the client) has the
        // full game log and will calculate XP correctly before marking FINISHED.

        return {
          cells: [{ index: cell.index, value: cell.value }],
          gameOver: true,
          isVictory: false,
        };
      }

      const revealedCells = getCascade(gridForCascade as any, index);

      return {
        cells: revealedCells,
        gameOver: false,
        isVictory: false,
      };
    }),

  // -----------------------------------------------------------------------
  // END GAME — Phase 3: Game Termination & Pre-Validation
  // -----------------------------------------------------------------------
  endGame: publicProcedure
    .input(
      z.object({
        gameId: z.string().uuid(),
        gameLog: z.array(
          z.object({
            index: z.number().int().min(0).max(80),
            value: z.number().int().min(0).max(9),
          }),
        ),
      }),
    )
    .mutation(async ({ input }) => {
      const { gameId, gameLog } = input;

      const session = await prisma.gameSession.findUnique({
        where: { id: gameId },
        include: { minesweeperSession: true },
      });

      if (!session || !session.minesweeperSession) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Game session not found" });
      }

      const cells = session.minesweeperSession.cells as {
        index: number;
        value: number;
        salt: string;
      }[];

      const dbCells = cells.map((c) => ({
        index: c.index,
        value: c.value,
      }));
      const validation = validateGameLog(gameLog, dbCells);
      if (!validation.valid) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Game log validation failed: ${validation.reason}`,
        });
      }

      const safeCellsRevealed = gameLog.filter((e) => e.value !== MINE_VALUE);
      const hitMine = gameLog.some((e) => e.value === MINE_VALUE);
      const isVictory = !hitMine && safeCellsRevealed.length >= SAFE_CELLS;

      const revealedCells: RevealedCell[] = safeCellsRevealed.map((e) => ({
        index: e.index,
        value: e.value,
      }));
      const xp = calculateXP(revealedCells, isVictory);

      const status = isVictory ? "WON" : "LOST";

      const circuit = await prisma.circuit.findFirstOrThrow({
        where: { gameId: session.gameId, circuitName: "game_state" },
      });

      const gridForProof = cells
        .sort((a, b) => a.index - b.index)
        .map((c) => ({
          index: c.index.toString(),
          value: c.value.toString(),
          salt: c.salt,
        }));

      if (session.status === "FINISHED") {
        const sp = await prisma.sessionPlayer.findFirst({
          where: { sessionId: session.id },
        });
        if (!sp) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Session has no registered player",
          });
        }

        await enqueueProof({
          type: "GAME_STATE",
          sessionId: session.id,
          gameId: session.gameId,
          circuitId: circuit.id,
          gameLog: gameLog as GameLogEntry[],
          grid: gridForProof as any,
          merkleRoot: session.minesweeperSession.merkleRoot,
        });

        return {
          xp: sp.xp,
          status: sp.isWinner ? "WON" : "LOST",
          isVictory: sp.isWinner,
          proofStatus: "Queued",
        };
      }

      const sessionPlayer = await loadSingleSessionPlayer(session.id);

      await prisma.$transaction(async (tx) => {
        await resolveSession(tx, {
          sessionId: session.id,
          gameId: session.gameId,
          playerAddress: sessionPlayer.playerAddress,
          xp,
          isVictory,
        });
      });

      await enqueueProof({
        type: "GAME_STATE",
        sessionId: session.id,
        gameId: session.gameId,
        circuitId: circuit.id,
        gameLog: gameLog as GameLogEntry[],
        grid: gridForProof as any,
        merkleRoot: session.minesweeperSession.merkleRoot,
      });

      return {
        xp,
        status,
        isVictory,
        proofStatus: "Queued",
      };
    }),

  // -----------------------------------------------------------------------
  // GET GAME — Poll for game state / proof status
  // -----------------------------------------------------------------------
  getGame: publicProcedure
    .input(z.object({ gameId: z.string().uuid() }))
    .query(async ({ input }) => {
      const session = await prisma.gameSession.findUnique({
        where: { id: input.gameId },
        include: {
          minesweeperSession: true,
          sessionPlayers: { take: 1 },
          proofs: {
            include: { verificationJob: true },
            orderBy: { createdAt: "desc" },
            take: 1,
          },
        },
      });

      if (!session || !session.minesweeperSession) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Game not found" });
      }

      const latestProof = session.proofs[0];
      const kurierJobId = latestProof?.kurierJobId ?? undefined;
      let proofStatus =
        latestProof?.verificationJob?.verificationStatus ?? "Queued";

      if (
        session.status === "FINISHED" &&
        kurierJobId &&
        verificationStatusNeedsKurierPull(proofStatus)
      ) {
        await syncKurierJobToDatabase(kurierJobId);
        const refreshed = await prisma.verificationJob.findUnique({
          where: { kurierJobId },
          select: { verificationStatus: true },
        });
        if (refreshed?.verificationStatus) {
          proofStatus = refreshed.verificationStatus;
        }
      }

      const sessionPlayer = session.sessionPlayers[0];

      return {
        id: session.id,
        merkleRoot: session.minesweeperSession.merkleRoot,
        status: session.status,
        xp: sessionPlayer?.xp ?? 0,
        isVictory: sessionPlayer?.isWinner ?? false,
        proofStatus,
        createdAt: session.createdAt,
      };
    }),

  // -----------------------------------------------------------------------
  // ON-CHAIN PAYLOAD — Server-signed result for publishResult
  // -----------------------------------------------------------------------
  getOnchainPayload: publicProcedure
    .input(
      z.object({
        gameId: z.string().uuid(),
        playerAddress: ethAddressSchema,
      }),
    )
    .mutation(async ({ input }) => {
      if (!env.SIGNING_PRIVATE_KEY) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Server signing is not configured (SIGNING_PRIVATE_KEY)",
        });
      }

      const addressLower = input.playerAddress.toLowerCase() as `0x${string}`;
      const pk = env.SIGNING_PRIVATE_KEY.startsWith("0x")
        ? (env.SIGNING_PRIVATE_KEY as `0x${string}`)
        : (`0x${env.SIGNING_PRIVATE_KEY}` as `0x${string}`);

      const session = await prisma.gameSession.findUnique({
        where: { id: input.gameId },
        include: {
          minesweeperSession: true,
          proofs: {
            include: { verificationJob: true },
            orderBy: { createdAt: "desc" },
            take: 1,
          },
        },
      });

      if (!session || !session.minesweeperSession) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Game session not found" });
      }
      if (session.status !== "FINISHED") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Game is not finished yet",
        });
      }

      const latestProof = session.proofs[0];
      const verificationStatus = latestProof?.verificationJob?.verificationStatus;
      const acceptedStatuses = [
        "SUBMITTED",
        "INCLUDED_IN_BLOCK",
        "FINALIZED",
        "AGGREGATION_PENDING",
        "AGGREGATED",
      ];
      if (!verificationStatus || !acceptedStatuses.includes(verificationStatus)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "ZK proof has not been verified on-chain yet",
        });
      }

      const sp = await prisma.sessionPlayer.findUnique({
        where: {
          sessionId_playerAddress: {
            sessionId: input.gameId,
            playerAddress: addressLower,
          },
        },
      });

      if (!sp) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Wallet does not match the one that started this game",
        });
      }

      const gameIdBytes32 = sessionUuidToGameIdBytes32(input.gameId);

      const signature = await signGameResult({
        sessionIdUuid: input.gameId,
        playerAddress: addressLower,
        xp: sp.xp,
        won: sp.isWinner,
        privateKey: pk,
      });

      return {
        sessionId: input.gameId,
        gameIdBytes32,
        gameId: gameIdBytes32,
        xp: sp.xp,
        xpEarned: sp.xp,
        isVictory: sp.isWinner,
        won: sp.isWinner,
        signature,
      };
    }),
});
