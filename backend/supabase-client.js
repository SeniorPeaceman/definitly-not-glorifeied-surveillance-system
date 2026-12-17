import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

export const SUPABASE_URL = "https://ghxbdqtmwgwjecwicejm.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_YjVZKF90AAAZQst-kdOKHw_h4XYy4gq";
export const SUPABASE_GAME_ID = "main";

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
const GAME_COLUMNS = "id,next_player_id,players,unassigned_scores,rules,quests,updated_at";

function normalizeGameRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    nextPlayerId: Number.isInteger(row.next_player_id) ? row.next_player_id : 1,
    players: Array.isArray(row.players) ? row.players : [],
    unassignedScores: Array.isArray(row.unassigned_scores) ? row.unassigned_scores : [],
    rules: row.rules && typeof row.rules === "object" ? row.rules : {},
    quests: row.quests && typeof row.quests === "object" ? row.quests : { global: null, players: [] },
    updatedAt: row.updated_at,
  };
}

export async function loadSharedGame() {
  const { data, error } = await supabase
    .from("game_state")
    .select(GAME_COLUMNS)
    .eq("id", SUPABASE_GAME_ID)
    .maybeSingle();
  if (error) throw error;
  return normalizeGameRow(data);
}

export async function saveSharedGame(changes) {
  const payload = { updated_at: new Date().toISOString() };
  if (Number.isInteger(changes.nextPlayerId)) payload.next_player_id = changes.nextPlayerId;
  if (Array.isArray(changes.players)) payload.players = changes.players;
  if (Array.isArray(changes.unassignedScores)) payload.unassigned_scores = changes.unassignedScores;
  if (changes.rules && typeof changes.rules === "object") payload.rules = changes.rules;
  if (changes.quests && typeof changes.quests === "object") payload.quests = changes.quests;

  const latest = await loadSharedGame();
  let result;
  if (latest) {
    result = await supabase
      .from("game_state")
      .update(payload)
      .eq("id", SUPABASE_GAME_ID)
      .select(GAME_COLUMNS)
      .single();
  } else {
    result = await supabase
      .from("game_state")
      .insert({
        id: SUPABASE_GAME_ID,
        next_player_id: 1,
        players: [],
        unassigned_scores: [],
        rules: {},
        quests: { global: null, players: [] },
        ...payload,
      })
      .select(GAME_COLUMNS)
      .single();

    if (result.error?.code === "23505") {
      result = await supabase
        .from("game_state")
        .update(payload)
        .eq("id", SUPABASE_GAME_ID)
        .select(GAME_COLUMNS)
        .single();
    }
  }

  if (result.error) throw result.error;
  return normalizeGameRow(result.data);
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
      if (updatedRow) onUpdate(normalizeGameRow(updatedRow));
    })
    .subscribe((status, error) => {
      onStatus?.(status, error);
    });
}
