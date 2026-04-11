import type { PrismaClient } from "@minesweeper/db";

export type DbTx = Omit<
  PrismaClient,
  | "$connect"
  | "$disconnect"
  | "$on"
  | "$transaction"
  | "$extends"
>;

export type ResolveSessionArgs = {
  sessionId: string;
  gameId: string;
  playerAddress: string;
  xp: number;
  isVictory: boolean;
};

/**
 * Atomically persist per-session XP, player aggregates, optional leaderboard bump, and FINISHED.
 */
export async function resolveSession(tx: DbTx, args: ResolveSessionArgs): Promise<void> {
  const { sessionId, gameId, playerAddress, xp, isVictory } = args;

  await tx.sessionPlayer.update({
    where: {
      sessionId_playerAddress: { sessionId, playerAddress },
    },
    data: { xp, isWinner: isVictory },
  });

  await tx.player.update({
    where: { id: playerAddress },
    data: {
      totalXp: { increment: xp },
      wins: { increment: isVictory ? 1 : 0 },
    },
  });

  await tx.$executeRaw`
    INSERT INTO player_game_leaderboard (id, player_address, game_id, best_session_xp, best_session_id, updated_at)
    VALUES (gen_random_uuid(), ${playerAddress}::text, ${gameId}::uuid, ${xp}, ${sessionId}::uuid, NOW())
    ON CONFLICT (player_address, game_id)
    DO UPDATE SET
      best_session_xp = EXCLUDED.best_session_xp,
      best_session_id = EXCLUDED.best_session_id,
      updated_at = NOW()
    WHERE player_game_leaderboard.best_session_xp < EXCLUDED.best_session_xp
  `;

  await tx.gameSession.update({
    where: { id: sessionId },
    data: { status: "FINISHED" },
  });
}
