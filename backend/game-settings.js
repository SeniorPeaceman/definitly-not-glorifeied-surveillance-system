export const STORAGE_KEY = "definitly-not-glorified-surveillance-system-v1";
export const LEGACY_STORAGE_KEY = "cue-carnival-game-v1";
export const RULES_STORAGE_KEY = "definitly-not-glorified-surveillance-system-rules-v1";
export const PLAYER_UPDATES_CHANNEL = "definitly-not-glorified-surveillance-system-players-v1";
export const DEFAULT_PLAYER_TIMER_SECONDS = 300;

export const CUES = [
  { id: "fist", label: "Schnick-Schnack-Schnuck", input: "points-fist", defaultPoints: 2, automatic: true, aggressive: false, penaltySeconds: 0 },
  { id: "raised-fist", label: "Raised fist", input: "points-raised-fist", defaultPoints: 3, automatic: false, aggressive: true, penaltySeconds: 5 },
  { id: "middle-finger", label: "Middle finger", input: "points-middle-finger", defaultPoints: 5, automatic: false, aggressive: true, penaltySeconds: 5 },
  { id: "open-mouth", label: "Open mouth", input: "points-open-mouth", defaultPoints: 1, automatic: false, aggressive: false, penaltySeconds: 0 },
  { id: "lowered-brows", label: "Lowered brows", input: "points-lowered-brows", defaultPoints: 1, automatic: false, aggressive: true, penaltySeconds: 5 },
  { id: "both-arms-raised", label: "Both arms raised", input: "points-both-arms-raised", defaultPoints: 2, automatic: false, aggressive: true, penaltySeconds: 5 },
  { id: "arms-spread", label: "Arms spread", input: "points-arms-spread", defaultPoints: 2, automatic: false, aggressive: true, penaltySeconds: 5 },
];

export const QUEST_POOL = [
  { id: "toast", title: "Make a toast", description: "Make the whole group laugh or cheer with a short toast." },
  { id: "compliment", title: "Compliment a player", description: "Give one specific compliment to another player." },
  { id: "switch-place", title: "Trade places", description: "Exchange places with another player without speaking." },
  { id: "silent-five", title: "Silent for five seconds", description: "Stay completely silent while all other players count to five." },
  { id: "pose", title: "Hold a pose", description: "Hold a creative pose until the staff confirms it." },
  { id: "group-cheer", title: "Lead a cheer", description: "Lead the group in a short synchronized cheer." },
];

export function createQuestAssignments(playerIds) {
  const activeIds = [...new Set(playerIds.filter((id) => Number.isInteger(id)))];
  const shuffle = (items) => {
    const copy = [...items];
    for (let index = copy.length - 1; index > 0; index -= 1) {
      const target = Math.floor(Math.random() * (index + 1));
      [copy[index], copy[target]] = [copy[target], copy[index]];
    }
    return copy;
  };
  const questOrder = shuffle(QUEST_POOL);
  const playerOrder = shuffle(activeIds);
  return {
    global: questOrder[0] ?? null,
    players: playerOrder.slice(0, 2).map((playerId, index) => ({
      playerId,
      quest: questOrder[(index + 1) % questOrder.length] ?? null,
    })),
  };
}
