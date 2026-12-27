import Alert from "@mui/joy/Alert";
import IconButton from "@mui/joy/IconButton";
import Stack from "@mui/joy/Stack";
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

/** How long a message about a sound stays, in milliseconds */
const TOAST_TIME = 12 * 1000;

/** At most this many messages at once, the oldest go first */
const MAX_TOASTS = 4;

/**
 * Sounds for a dispatcher (the "dispatcherSounds" setting): at the station the user dispatches (by the mySteamId
 * setting), otherwise the one whose timetable is open. See findDispatcherAlerts for what they are about. Each sound
 * comes with a short message that tells which train and signal it is about.
 */
const DispatcherSounds: FunctionComponent = () => {
  const { t } = useTranslation("translation", { keyPrefix: "DispatcherSounds" });
  const [volume] = useSetting("dispatcherSoundVolume");
  const [toasts, setToasts] = useState<DispatcherAlert[]>([]);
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

  useEffect(() => {
    // while the browser doesn't allow sound yet, nothing counts as heard: it sounds once it's allowed
    if (!stationName || !stationTimetable || !trains || !canPlayDispatcherSounds()) return;

    if (heard.current.station !== stationName) heard.current = { station: stationName, keys: new Set() };

    const roles = getSignalRoles(dataProvider.signalsData$.value);
    const alerts = findDispatcherAlerts(stationName, stationTimetable, trains, roles, timeSubj$.value);
    const previous = heard.current.keys;
    const sounds = new Set<DispatcherSound>();
    const keys = new Set<string>();
    const fresh: DispatcherAlert[] = [];

    for (const alert of alerts) {
      keys.add(alert.key);
      if (previous.has(alert.key)) continue;

      sounds.add(alert.sound);
      fresh.push(alert);
    }

    // a departure sounds once per train, also when its signal clears and goes back to stop while it's still there
    const trainIds = new Set(trains.map((train) => train.Id));
    for (const key of previous) {
      if (key.startsWith("departure:") && trainIds.has(key.split(":")[1])) keys.add(key);
    }

    heard.current.keys = keys;

    if (fresh.length > 0) {
      // with the sound, not in the effect itself
      setTimeout(() => setToasts((current) => [...current, ...fresh].slice(-MAX_TOASTS)), 0);
      setTimeout(
        () => setToasts((current) => current.filter((toast) => !fresh.some((alert) => alert.key === toast.key))),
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

  return (
    <Stack
      spacing={1}
      alignItems="center"
      sx={{ position: "fixed", top: "4rem", left: "50%", transform: "translateX(-50%)", zIndex: 1100 }}>
      {toasts.map((toast) => (
        <Alert
          key={toast.key}
          role="status"
          variant="solid"
          color={toast.sound === "departure" ? "warning" : "danger"}
          sx={{ width: "min(90vw, 420px)", boxShadow: "lg", alignItems: "center" }}
          endDecorator={
            <IconButton
              size="sm"
              variant="plain"
              color="neutral"
              aria-label={t("Dismiss")}
              sx={{ color: "inherit" }}
              onClick={() => setToasts((current) => current.filter((other) => other.key !== toast.key))}>
              ✕
            </IconButton>
          }>
          <Typography level="title-sm" textColor="inherit">
            {toast.sound === "departure"
              ? t("Departure", {
                  train: toast.trainNo,
                  signal: toast.signal,
                  time: moment(toast.departureTime).format("LTS"),
                })
              : t("Approach", { train: toast.trainNo, signal: toast.signal })}
          </Typography>
        </Alert>
      ))}
    </Stack>
  );
};

export default DispatcherSounds;
