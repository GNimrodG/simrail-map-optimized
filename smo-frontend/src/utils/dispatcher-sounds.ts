import UnplayableStations from "../assets/unplayable-stations.json";
import { findStationForSignal } from "./geom-utils";
import { Signal, SimplifiedTimtableEntry, Train } from "./types";

export type DispatcherSound = "departure" | "approach" | "waiting";

/** A train is told about this long before its departure, in milliseconds */
const DEPARTURE_WARNING_MS = 30 * 1000;

/** A train this close to a signal of the station (metres) is at the station */
const STATION_DISTANCE = 2000;

/** A train is approaching an entry signal from this distance, in metres */
const APPROACH_DISTANCE = 1500;

/** Slower than this (km/h) a train is standing, not approaching */
const MOVING_SPEED = 5;

export interface DispatcherAlert {
  sound: DispatcherSound;
  /** The same for as long as it's the same situation, so it sounds once */
  key: string;
  trainId: string;
  trainNo: string;
  /** The signal at stop */
  signal: string;
  /** The train's scheduled departure, for a "departure" */
  departureTime?: string;
}

/** The station and the points controlled from it. */
export function getControlledPoints(stationName: string): Set<string> {
  const subStations = UnplayableStations.find((station) => station.Name === stationName)?.SubStations ?? [];
  return new Set([stationName, ...subStations]);
}

/**
 * What a station's dispatcher should hear about now:
 * - "approach": a train is less than 1.5 km from one of the station's entry signals, which is at stop,
 * - "waiting": a train is standing before one of the station's entry signals, which is at stop (the caller repeats
 *   this one for as long as it lasts),
 * - "departure": a train in the station is due to leave within half a minute (or is late) and its signal is at stop.
 *
 * @param stationName The dispatcher's station
 * @param entries The station's timetable, with the entries of its sub-stations
 * @param trains The trains on the server
 * @param roles The signals' roles by name, see getSignalRoles
 * @param now The server's time (as timeSubj$ gives it)
 */
export function findDispatcherAlerts(
  stationName: string,
  entries: SimplifiedTimtableEntry[],
  trains: Train[],
  roles: Map<string, string | null>,
  now: number,
): DispatcherAlert[] {
  const points = getControlledPoints(stationName);
  const alerts: DispatcherAlert[] = [];

  // the trains standing before a red signal of the station, by number
  const waiting = new Map<string, { train: Train; point: string; role: string | null; signalName: string }>();

  for (const train of trains) {
    const data = train.TrainData;
    if (!data.SignalInFront || data.SignalInFrontSpeed !== 0 || data.DistanceToSignalInFront > STATION_DISTANCE) {
      continue;
    }

    const signalName = data.SignalInFront.split("@")[0];
    const point = findStationForSignal(signalName)?.Name;
    if (!point || !points.has(point)) continue;

    const role = roles.get(signalName) ?? null;
    waiting.set(train.TrainNoLocal, { train, point, role, signalName });

    if (data.DistanceToSignalInFront >= APPROACH_DISTANCE) continue;

    const alert = { trainId: train.Id, trainNo: train.TrainNoLocal, signal: signalName };
    if (data.Velocity > MOVING_SPEED) {
      if (role === "entry" || role === "entry-exit") {
        alerts.push({ sound: "approach", key: `approach:${train.Id}:${signalName}`, ...alert });
      }
    } else if (role === "entry") {
      // not at a signal that is also an exit: a train standing before one may be at its platform
      alerts.push({ sound: "waiting", key: `waiting:${train.Id}:${signalName}`, ...alert });
    }
  }

  if (waiting.size === 0) return alerts;

  for (const entry of entries.flatMap((entry) => [entry, ...(entry.subStationEntries ?? [])])) {
    const candidate = waiting.get(entry.trainNoLocal);
    if (!candidate || !entry.departureTime) continue;

    const { train, point, role, signalName } = candidate;
    // before the entry signal the train isn't in the station yet: that's the other sound
    if (point !== entry.stationName || role === "entry") continue;
    // the timetable index is the first point the train hasn't left yet
    if (train.TrainData.VDDelayedTimetableIndex !== entry.index) continue;
    if (new Date(entry.departureTime).getTime() - now > DEPARTURE_WARNING_MS) continue;

    alerts.push({
      sound: "departure",
      key: `departure:${train.Id}:${entry.index}`,
      trainId: train.Id,
      trainNo: train.TrainNoLocal,
      signal: signalName,
      departureTime: entry.departureTime,
    });
  }

  return alerts;
}

let roleCache: { count: number; roles: Map<string, string | null> } | undefined;

/**
 * The signals' roles ("entry", "exit", ...) by name. The signal list is new on every status update while the roles
 * hardly ever change, so they are only read again when the number of signals changes.
 */
export function getSignalRoles(signals: Signal[]): Map<string, string | null> {
  if (roleCache?.count !== signals.length) {
    roleCache = { count: signals.length, roles: new Map(signals.map((signal) => [signal.Name, signal.Role ?? null])) };
  }
  return roleCache.roles;
}

let audioContext: AudioContext | undefined;

function getAudioContext(): AudioContext | undefined {
  if (!audioContext) {
    if (typeof AudioContext === "undefined") return undefined;
    audioContext = new AudioContext();
  }
  return audioContext;
}

/**
 * Browsers only let a page make sound after the user did something on it: call this from a click or key press, so
 * the sounds can play later on their own.
 */
export function unlockDispatcherSounds() {
  const context = getAudioContext();
  if (context?.state === "suspended") {
    context.resume().catch(() => {
      // still not allowed, the next click tries again
    });
  }
}

/** Whether a sound would be heard now (the browser allowed it). */
export function canPlayDispatcherSounds(): boolean {
  return getAudioContext()?.state === "running";
}

/** The notes of each sound: frequency (Hz), start and length (seconds) */
const NOTES: Record<DispatcherSound, [frequency: number, start: number, length: number][]> = {
  // a two-tone station chime
  departure: [
    [880, 0, 0.35],
    [660, 0.3, 0.6],
  ],
  // three short, higher beeps
  approach: [
    [1320, 0, 0.12],
    [1320, 0.2, 0.12],
    [1320, 0.4, 0.12],
  ],
  // two longer, lower beeps
  waiting: [
    [740, 0, 0.25],
    [740, 0.35, 0.25],
  ],
};

/**
 * Plays one of the dispatcher's sounds.
 *
 * @param volume 0-100
 */
export function playDispatcherSound(sound: DispatcherSound, volume: number) {
  const context = getAudioContext();
  if (context?.state !== "running" || volume <= 0) return;

  const peak = Math.min(1, volume / 100) * 0.4;

  for (const [frequency, start, length] of NOTES[sound]) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const from = context.currentTime + start;

    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    // a short fade in and a longer fade out, without them a tone starts and ends with a click
    gain.gain.setValueAtTime(0, from);
    gain.gain.linearRampToValueAtTime(peak, from + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, from + length);

    oscillator.connect(gain).connect(context.destination);
    oscillator.start(from);
    oscillator.stop(from + length + 0.05);
  }
}
