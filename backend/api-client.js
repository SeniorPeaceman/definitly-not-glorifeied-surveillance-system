export function getGameApiUrl() {
  const meta = document.querySelector('meta[name="game-api-url"]');
  const url = meta?.content?.trim();
  return url && !url.includes("__GAME_API_URL__") ? url.replace(/\/$/, "") : "";
}

export async function apiRequest(path, options = {}) {
  const apiUrl = getGameApiUrl();
  if (!apiUrl) return undefined;

  const response = await fetch(`${apiUrl}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers ?? {}),
    },
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Game API ${response.status}: ${body}`);
  }

  return response.json();
}

export function getSharedGame() {
  return apiRequest("/api/game");
}

export function saveSharedRules(rules) {
  return apiRequest("/api/game/rules", {
    method: "PUT",
    body: JSON.stringify(rules),
  });
}

export function upsertSharedPlayer(player) {
  return apiRequest("/api/game/players", {
    method: "POST",
    body: JSON.stringify(player),
  });
}

export function adjustSharedPlayer(playerId, amount) {
  return apiRequest(`/api/game/players/${playerId}/adjust`, {
    method: "POST",
    body: JSON.stringify({ amount }),
  });
}

export function deleteExpiredSharedPlayers(nowEpochMs = Date.now()) {
  return apiRequest("/api/game/players/expired", {
    method: "DELETE",
    body: JSON.stringify({ nowEpochMs }),
  });
}

export function resetSharedGame() {
  return apiRequest("/api/game/reset", { method: "POST" });
}
