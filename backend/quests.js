export const QUEST_POOL = [
  { id: "toast", title: "Make a toast", description: "Make the whole group laugh or cheer with a short toast." },
  { id: "compliment", title: "Compliment a player", description: "Give one specific compliment to another player." },
  { id: "switch-place", title: "Trade places", description: "Exchange places with another player without speaking." },
  { id: "silent-five", title: "Stay silent", description: "Stay completely silent until the staff confirms the quest." },
  { id: "pose", title: "Hold a pose", description: "Hold a creative pose until the staff confirms it." },
  { id: "group-cheer", title: "Lead a cheer", description: "Lead the group in a short synchronized cheer." },
];

export function createQuestAssignments(playerIds, holdSeconds = 10) {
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
  const now = Date.now();
  const expiresAt = now + holdSeconds * 1000;
  const playerOrder = shuffle(activeIds);

  return {
    global: questOrder[0]
      ? { ...questOrder[0], assignedAt: now, expiresAt, holdSeconds }
      : null,
    players: activeIds.length >= 2
      ? playerOrder.slice(0, 2).map((playerId, index) => ({
          playerId,
          quest: questOrder[index + 1]
            ? { ...questOrder[index + 1], assignedAt: now, expiresAt, holdSeconds }
            : null,
        }))
      : [],
  };
}
