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
  if (!row) return null;

  return {
    nextPlayerId: Number.isInteger(row.nextPlayerId) ? row.nextPlayerId : 1,
    players: Array.isArray(row.players) ? row.players : [],
    unassignedScores: Array.isArray(row.unassignedScores) ? row.unassignedScores : [],
    rules: row.rules && typeof row.rules === "object" ? row.rules : {},
  };
}

export async function writeSharedGameState(gameState) {
  const changes = {};
  if (Number.isInteger(gameState.nextPlayerId)) changes.nextPlayerId = gameState.nextPlayerId;
  if (Array.isArray(gameState.players)) changes.players = gameState.players;
  if (Array.isArray(gameState.unassignedScores)) changes.unassignedScores = gameState.unassignedScores;
  if (gameState.rules && typeof gameState.rules === "object") changes.rules = gameState.rules;
  return saveSharedGame(changes);
}

export function subscribeToSharedGameState(onUpdate, onStatus) {
  return subscribeSharedGame((row) => {
    if (!row) return;
    onUpdate({
      nextPlayerId: Number.isInteger(row.nextPlayerId) ? row.nextPlayerId : 1,
      players: Array.isArray(row.players) ? row.players : [],
      unassignedScores: Array.isArray(row.unassignedScores) ? row.unassignedScores : [],
      rules: row.rules && typeof row.rules === "object" ? row.rules : {},
    });
  }, onStatus);
}
