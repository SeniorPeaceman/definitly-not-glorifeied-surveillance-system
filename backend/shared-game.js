import {
  loadSharedGame,
  saveSharedGame,
  subscribeSharedGame,
} from "./supabase-client.js";

export const SHARED_GAME_ID = "main";

export function createEmptyGameState() {
  return {
    nextPlayerId: 1,
    players: [],
    unassignedScores: [],
    rules: {},
  };
}

export async function readSharedGameState() {
  const row = await loadSharedGame();
  if (!row) return createEmptyGameState();

  return {
    nextPlayerId: Number.isInteger(row.next_player_id) ? row.next_player_id : 1,
    players: Array.isArray(row.players) ? row.players : [],
    unassignedScores: Array.isArray(row.unassigned_scores) ? row.unassigned_scores : [],
    rules: row.rules && typeof row.rules === "object" ? row.rules : {},
  };
}

export async function writeSharedGameState(gameState) {
  const latest = await readSharedGameState().catch(() => createEmptyGameState());
  const suppliedPlayers = Array.isArray(gameState.players) ? gameState.players : [];
  const playersById = new Map(latest.players.map((player) => [player.id, player]));
  for (const player of suppliedPlayers) {
    if (Number.isInteger(player.id) && Number.isFinite(player.points)) {
      playersById.set(player.id, player);
    }
  }

  return saveSharedGame({
    nextPlayerId: Math.max(gameState.nextPlayerId ?? 1, latest.nextPlayerId ?? 1),
    players: [...playersById.values()],
    unassignedScores: Array.isArray(gameState.unassignedScores) ? gameState.unassignedScores : [],
    rules: gameState.rules && typeof gameState.rules === "object" ? gameState.rules : {},
  });
}

export function subscribeToSharedGameState(onUpdate, onStatus) {
  return subscribeSharedGame((row) => {
    if (!row) return;
    onUpdate({
      nextPlayerId: Number.isInteger(row.next_player_id) ? row.next_player_id : 1,
      players: Array.isArray(row.players) ? row.players : [],
      unassignedScores: Array.isArray(row.unassigned_scores) ? row.unassigned_scores : [],
      rules: row.rules && typeof row.rules === "object" ? row.rules : {},
    });
  }, onStatus);
}
