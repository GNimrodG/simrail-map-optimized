import Alert from "@mui/joy/Alert";
import IconButton from "@mui/joy/IconButton";
import Stack from "@mui/joy/Stack";
import Tooltip from "@mui/joy/Tooltip";
import Typography from "@mui/joy/Typography";
import moment from "moment";
import { type FunctionComponent, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import useBehaviorSubj from "../hooks/useBehaviorSubj";
import { useSetting } from "../hooks/useSetting";
import useStationTimetableEntries from "../hooks/useStationTimetableEntries";
import { dataProvider } from "../utils/data-manager";
import {
  canPlayDispatcherSounds,
  type DispatcherAlert,
  type DispatcherSound,
  findDispatcherAlerts,
  getSignalRoles,
  playDispatcherSound,
  unlockDispatcherSounds,
} from "../utils/dispatcher-sounds";
import SelectedStationTimetableContext from "../utils/selected-station-timetable-context";
import { isSteamId } from "../utils/steam-id";
import { timeSubj$ } from "../utils/time";
import BellSlashIcon from "./icons/bell-slash.svg?react";
import XMarkIcon from "./icons/xmark-solid.svg?react";

/** How long a message about a sound stays, in milliseconds */
const TOAST_TIME = 12 * 1000;

/** At most this many messages at once, the oldest go first */
const MAX_TOASTS = 4;

/** A train standing before an entry signal is warned about this often, in milliseconds */
const WAITING_INTERVAL = 60 * 1000;

/** The small buttons of a message */
const ICON_BUTTON_SX = { "--IconButton-size": "1.75rem", "& svg": { width: "0.9rem", height: "0.9rem" } };

/** A message on the screen: what it's about, and for a waiting train for how long (in minutes) */
interface Toast extends DispatcherAlert {
  id: string;
  minutes?: number;
}

/**
 * Sounds for a dispatcher (the "dispatcherSounds" setting): at the station the user dispatches (by the mySteamId
 * setting), otherwise the one whose timetable is open. See findDispatcherAlerts for what they are about. Each sound
 * comes with a short message that tells which train and signal it is about. A train standing before an entry signal
 * is warned about again every minute, until the user silences it for that train.
 */
const DispatcherSounds: FunctionComponent = () => {
  const { t } = useTranslation("translation", { keyPrefix: "DispatcherSounds" });
  const [volume] = useSetting("dispatcherSoundVolume");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [mySteamId] = useSetting("mySteamId");
  const stations = useBehaviorSubj(dataProvider.stationsData$);
  const trains = useBehaviorSubj(dataProvider.trainsData$);
  const { selectedStationTimetable } = useContext(SelectedStationTimetableContext);

  const myStation = isSteamId(mySteamId)
    ? stations?.find((station) => station.DispatchedBy?.[0]?.SteamId === mySteamId)?.Name
    : undefined;
  const stationName = myStation ?? selectedStationTimetable ?? "";
  const { stationTimetable } = useStationTimetableEntries(stationName);

  // the situations that already made their sound, of the station they are for
  const heard = useRef<{ station: string; keys: Set<string> }>({ station: "", keys: new Set() });

  // the trains standing before an entry signal: since when, and when they were last warned about
  const waiting = useRef(new Map<string, { since: number; warned: number }>());
  // the trains (by id) the user wants no more of those warnings about
  const silenced = useRef(new Set<string>());

  useEffect(() => {
    // while the browser doesn't allow sound yet, nothing counts as heard: it sounds once it's allowed
    if (!stationName || !stationTimetable || !trains || !canPlayDispatcherSounds()) return;

    if (heard.current.station !== stationName) {
      heard.current = { station: stationName, keys: new Set() };
      waiting.current.clear();
    }

    const roles = getSignalRoles(dataProvider.signalsData$.value);
    const alerts = findDispatcherAlerts(stationName, stationTimetable, trains, roles, timeSubj$.value);
    const previous = heard.current.keys;
    const sounds = new Set<DispatcherSound>();
    const keys = new Set<string>();
    const fresh: Toast[] = [];
    const now = Date.now();

    for (const alert of alerts) {
      if (alert.sound === "waiting") {
        // the first warning comes a minute after the train stopped: its approach was already told
        const state = waiting.current.get(alert.key) ?? { since: now, warned: now };
        waiting.current.set(alert.key, state);
        if (now - state.warned < WAITING_INTERVAL || silenced.current.has(alert.trainId)) continue;

        state.warned = now;
        const minutes = Math.round((now - state.since) / WAITING_INTERVAL);
        sounds.add(alert.sound);
        fresh.push({ ...alert, id: `${alert.key}:${minutes}`, minutes });
        continue;
      }

      keys.add(alert.key);
      if (previous.has(alert.key)) continue;

      sounds.add(alert.sound);
      fresh.push({ ...alert, id: alert.key });
    }

    // no longer standing there
    const waitingKeys = new Set(alerts.filter((alert) => alert.sound === "waiting").map((alert) => alert.key));
    for (const key of waiting.current.keys()) {
      if (!waitingKeys.has(key)) waiting.current.delete(key);
    }

    // a departure sounds once per train, also when its signal clears and goes back to stop while it's still there
    const trainIds = new Set(trains.map((train) => train.Id));
    for (const trainId of silenced.current) {
      if (!trainIds.has(trainId)) silenced.current.delete(trainId);
    }
    for (const key of previous) {
      if (key.startsWith("departure:") && trainIds.has(key.split(":")[1])) keys.add(key);
    }

    heard.current.keys = keys;

    if (fresh.length > 0) {
      // with the sound, not in the effect itself
      setTimeout(() => setToasts((current) => [...current, ...fresh].slice(-MAX_TOASTS)), 0);
      setTimeout(
        () => setToasts((current) => current.filter((toast) => !fresh.some((other) => other.id === toast.id))),
        TOAST_TIME,
      );
    }

    // one after the other when both are due at once
    // (not cancelled on the next update: the keys are already marked as heard)
    let delay = 0;
    for (const sound of sounds) {
      setTimeout(() => playDispatcherSound(sound, volume), delay);
      delay += 1200;
    }
  }, [stationName, stationTimetable, trains, volume]);

  // a sample when the volume is changed
  const sampledVolume = useRef(volume);
  useEffect(() => {
    if (sampledVolume.current === volume) return;
    sampledVolume.current = volume;

    const timeout = setTimeout(() => playDispatcherSound("departure", volume), 150);
    return () => clearTimeout(timeout);
  }, [volume]);

  // sound is only allowed after the user did something on the page (e.g. after a reload)
  useEffect(() => {
    globalThis.addEventListener("pointerdown", unlockDispatcherSounds);
    globalThis.addEventListener("keydown", unlockDispatcherSounds);
    unlockDispatcherSounds();

    return () => {
      globalThis.removeEventListener("pointerdown", unlockDispatcherSounds);
      globalThis.removeEventListener("keydown", unlockDispatcherSounds);
    };
  }, []);

  if (toasts.length === 0) return null;

  const dismiss = (id: string) => setToasts((current) => current.filter((toast) => toast.id !== id));

  return (
    <Stack
      spacing={1}
      alignItems="center"
      sx={{ position: "fixed", top: "4rem", left: "50%", transform: "translateX(-50%)", zIndex: 1100 }}>
      {toasts.map((toast) => {
        const color = toast.sound === "departure" ? "warning" : "danger";

        return (
          <Alert
            key={toast.id}
            role="status"
            variant="solid"
            color={color}
            sx={{ width: "min(90vw, 420px)", boxShadow: "lg", alignItems: "center" }}
            endDecorator={
              <Stack direction="row" spacing={0.5}>
                {toast.sound === "waiting" && (
                  <Tooltip title={t("Silence", { train: toast.trainNo })} arrow placement="bottom">
                    <IconButton
                      size="sm"
                      variant="solid"
                      color="danger"
                      aria-label={t("Silence", { train: toast.trainNo })}
                      sx={ICON_BUTTON_SX}
                      onClick={() => {
                        silenced.current.add(toast.trainId);
                        setToasts((current) => current.filter((other) => other.trainId !== toast.trainId));
                      }}>
                      <BellSlashIcon />
                    </IconButton>
                  </Tooltip>
                )}
                <IconButton
                  size="sm"
                  variant="solid"
                  color={color}
                  aria-label={t("Dismiss")}
                  sx={ICON_BUTTON_SX}
                  onClick={() => dismiss(toast.id)}>
                  <XMarkIcon />
                </IconButton>
              </Stack>
            }>
            <Typography level="title-sm" textColor="inherit">
              {toast.sound === "departure" &&
                t("Departure", {
                  train: toast.trainNo,
                  signal: toast.signal,
                  time: moment(toast.departureTime).format("LTS"),
                })}
              {toast.sound === "approach" && t("Approach", { train: toast.trainNo, signal: toast.signal })}
              {toast.sound === "waiting" &&
                t("Waiting", { train: toast.trainNo, signal: toast.signal, count: toast.minutes ?? 1 })}
            </Typography>
          </Alert>
        );
      })}
    </Stack>
  );
};

export default DispatcherSounds;
