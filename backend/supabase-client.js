import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

export const SUPABASE_URL = "https://ghxbdqtmwgwjecwicejm.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_YjVZKF90AAAZQst-kdOKHw_h4XYy4gq";
export const SUPABASE_GAME_ID = "main";

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

export async function loadSharedGame() {
  const { data, error } = await supabase
    .from("game_state")
    .select("next_player_id,players,unassigned_scores,rules,updated_at")
    .eq("id", SUPABASE_GAME_ID)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function saveSharedGame(gameState) {
  const latest = await loadSharedGame().catch(() => null);
  const suppliedPlayers = Array.isArray(gameState.players) ? gameState.players : [];
  const latestPlayers = Array.isArray(latest?.players) ? latest.players : [];
  const playersById = new Map(latestPlayers.map((player) => [player.id, player]));
  for (const player of suppliedPlayers) {
    if (Number.isInteger(player.id) && Number.isFinite(player.points)) {
      playersById.set(player.id, player);
    }
  }

  const { data, error } = await supabase
    .from("game_state")
    .upsert({
      id: SUPABASE_GAME_ID,
      next_player_id: Math.max(gameState.nextPlayerId ?? 1, latest?.next_player_id ?? 1),
      players: [...playersById.values()],
      unassigned_scores: gameState.unassignedScores,
      rules: gameState.rules,
      updated_at: new Date().toISOString(),
    }, { onConflict: "id" })
    .select("id,next_player_id,players,unassigned_scores,rules,updated_at")
    .single();
  if (error) throw error;

  if (!Array.isArray(data?.players)) {
    throw new Error("Supabase returned no players array after save.");
  }
  console.log("Supabase player sync verified:", data.players);
  return data;
}

export function subscribeSharedGame(onUpdate, onStatus) {
  return supabase
    .channel("game-state-main")
    .on("postgres_changes", {
      event: "*",
      schema: "public",
      table: "game_state",
      filter: `id=eq.${SUPABASE_GAME_ID}`,
    }, ({ new: updatedRow }) => {
      if (updatedRow) onUpdate(updatedRow);
    })
    .subscribe((status, error) => {
      onStatus?.(status, error);
    });
}
