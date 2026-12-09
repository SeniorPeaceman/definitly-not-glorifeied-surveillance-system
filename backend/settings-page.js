import {
  CUES,
  DEFAULT_PLAYER_TIMER_SECONDS,
  LEGACY_STORAGE_KEY,
  STORAGE_KEY,
} from "./game-settings.js";

const settingsStatus = document.querySelector("#settings-status");
const timerMinutesInput = document.querySelector("#player-timer-minutes");
const timerSecondsInput = document.querySelector("#player-timer-seconds");

function readStoredGame() {
  try {
    const storedValue = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY);
    const storedGame = JSON.parse(storedValue ?? "null");
    return storedGame && typeof storedGame === "object" ? storedGame : {};
  } catch {
    return {};
  }
}

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

function getTimerSeconds() {
  const minutes = clamp(Number(timerMinutesInput.value) || 0, 0, 60);
  const seconds = clamp(Number(timerSecondsInput.value) || 0, 0, 59);
  return clamp(minutes * 60 + seconds, 5, 3600);
}

function formatTimer(seconds) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

function updateTimerOutput() {
  document.querySelector("#player-timer-value").value = formatTimer(getTimerSeconds());
}

function normalizeTimerInputs() {
  const duration = getTimerSeconds();
  timerMinutesInput.value = String(Math.floor(duration / 60));
  timerSecondsInput.value = String(duration % 60);
  updateTimerOutput();
}

function saveSettings() {
  const storedGame = readStoredGame();
  const previousSettings = storedGame.settings && typeof storedGame.settings === "object"
    ? storedGame.settings
    : {};
  const settings = {
    ...previousSettings,
    playerTimerSeconds: getTimerSeconds(),
    ...Object.fromEntries(CUES.map((cue) => [
      cue.id,
      Number(document.querySelector(`#${cue.input}`).value),
    ])),
  };

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...storedGame, settings }));
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    settingsStatus.textContent = "Settings saved.";
  } catch {
    settingsStatus.textContent = "Browser storage is unavailable; settings will not persist.";
  }
}

const savedSettings = readStoredGame().settings ?? {};
const savedTimerSeconds = Number.isFinite(savedSettings.playerTimerSeconds)
  ? clamp(savedSettings.playerTimerSeconds, 5, 3600)
  : DEFAULT_PLAYER_TIMER_SECONDS;
timerMinutesInput.value = String(Math.floor(savedTimerSeconds / 60));
timerSecondsInput.value = String(savedTimerSeconds % 60);

for (const cue of CUES) {
  const input = document.querySelector(`#${cue.input}`);
  const output = document.querySelector(`#${cue.input}-value`);
  const savedPoints = savedSettings[cue.id];
  input.value = String(Number.isFinite(savedPoints) ? clamp(savedPoints, 0, 10) : cue.defaultPoints);
  output.value = `+${input.value}`;
  input.addEventListener("input", () => {
    output.value = `+${input.value}`;
    saveSettings();
  });
}

for (const input of [timerMinutesInput, timerSecondsInput]) {
  input.addEventListener("input", updateTimerOutput);
  input.addEventListener("change", () => {
    normalizeTimerInputs();
    saveSettings();
  });
}

updateTimerOutput();
