import Sheet from "@mui/joy/Sheet";
import { type FunctionComponent, Suspense, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useMap } from "react-leaflet";
import { debounceTime, fromEvent, throttleTime } from "rxjs";

import useBehaviorSubj from "../hooks/useBehaviorSubj";
import { useIsDocumentFocused } from "../hooks/useIsDocumentFocused";
import { useProfileData } from "../hooks/useProfileData";
import { useSetting } from "../hooks/useSetting";
import { lazyChunk } from "../utils/chunk-reload";
import { dataProvider } from "../utils/data-manager";
import MapLinesContext from "../utils/map-lines-context";
import SelectedTrainContext from "../utils/selected-train-context";
import Loading from "./Loading";

const TrainMarkerPopup = lazyChunk(() => import("./markers/train/TrainMarkerPopup"));

/** A selected train missing from the server's trains this long has despawned (not just one update without it). */
const DESPAWN_GRACE_MS = 10_000;

const SelectedTrainInfo: FunctionComponent = () => {
  const map = useMap();
  const { selectedTrain, setSelectedTrain } = useContext(SelectedTrainContext);
  const { setMapLines } = useContext(MapLinesContext);
  const [isCollapsed, setIsCollapsed] = useState<boolean>(false);
  const [useAltTracking] = useSetting("useAltTracking");

  const trains = useBehaviorSubj(dataProvider.trainsData$);

  const [showLineToNextSignal] = useSetting("showLineToNextSignal");

  const selectedTrainData = useMemo(() => {
    if (!selectedTrain) return null;

    const train = trains.find((train) => train.TrainNoLocal === selectedTrain.trainNo);
    if (!train) return null;

    return train;
  }, [selectedTrain, trains]);

  const { userData: selectedTrainUserData } = useProfileData(
    selectedTrainData?.TrainData.ControlledBySteamID,
    selectedTrainData?.TrainData.ControlledByXboxID,
  );

  // The selection ends when its train despawns: its panel is gone by then, so nothing else could end it (and a
  // followed train would come back selected under the same number). A train that hasn't been on the map yet (opened
  // from the spawn list or a link) stays selected until it spawns.
  const selectedTrainNo = selectedTrain?.trainNo;
  const isSelectedTrainPresent = !!selectedTrainData;
  const hasTrains = trains.length > 0;
  const seenTrainNo = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedTrainNo) return;

    if (isSelectedTrainPresent) {
      seenTrainNo.current = selectedTrainNo;
      return;
    }

    // no trains at all: the data isn't there (connecting, a server restart), not this train
    if (seenTrainNo.current !== selectedTrainNo || !hasTrains) return;

    const timeout = setTimeout(() => {
      seenTrainNo.current = null;
      setSelectedTrain(null);
      if (showLineToNextSignal) setMapLines(null);
    }, DESPAWN_GRACE_MS);

    return () => clearTimeout(timeout);
  }, [selectedTrainNo, isSelectedTrainPresent, hasTrains, setSelectedTrain, setMapLines, showLineToNextSignal]);

  // Pause following when dragging the map and resume after a delay
  useEffect(() => {
    if (!map || !selectedTrain?.follow) {
      return;
    }

    let isPaused = false;
    let timeout: number;

    const setPaused = (paused: boolean) => {
      isPaused = paused;
      setSelectedTrain(
        selectedTrain?.trainNo ? { trainNo: selectedTrain.trainNo, follow: selectedTrain.follow, paused } : null,
      );
    };

    setPaused(false);

    const clearPause = () => {
      setPaused(false);
    };

    // Pause following when dragging the map
    const startSub = fromEvent(map, "dragstart")
      .pipe(throttleTime(100))
      .subscribe(() => {
        if (isPaused) {
          clearTimeout(timeout);
          timeout = setTimeout(clearPause, 5000);
          return;
        }

        setPaused(true);
      });

    // This is to prevent the train from jumping back to the center of the map while dragging
    const middleSub = fromEvent(map, "drag")
      .pipe(debounceTime(100))
      .subscribe(() => {
        if (isPaused) {
          clearTimeout(timeout);
          timeout = setTimeout(clearPause, 5000);
        }
      });

    // Resume following after dragging ends
    const endSub = fromEvent(map, "dragend")
      .pipe(debounceTime(500))
      .subscribe(() => {
        if (isPaused) {
          clearTimeout(timeout);
          timeout = setTimeout(clearPause, 5000);
        }
      });

    return () => {
      startSub.unsubscribe();
      middleSub.unsubscribe();
      endSub.unsubscribe();
      clearTimeout(timeout);
    };
  }, [selectedTrain?.trainNo, selectedTrain?.follow, map, setSelectedTrain]);

  const focused = useIsDocumentFocused();
  const [reduceBackgroundUpdates] = useSetting("reduceBackgroundUpdates");

  // Follow selected train
  useEffect(() => {
    if (selectedTrain?.follow && map) {
      const train = trains.find((train) => train.TrainNoLocal === selectedTrain.trainNo);
      if (train) {
        if (!useAltTracking && !selectedTrain.paused) {
          if (reduceBackgroundUpdates && !focused) {
            map.setView([train.TrainData.Latitude, train.TrainData.Longitude], map.getZoom(), { animate: false });
          } else {
            map.panTo([train.TrainData.Latitude, train.TrainData.Longitude], {
              animate: true,
              duration: 1,
            });
          }
        }

        if (showLineToNextSignal && train.TrainData.SignalInFront) {
          const signalId = train.TrainData.SignalInFront.split("@")[0];
          const signal = dataProvider.signalsData$.value.find((signal) => signal.Name === signalId);

          if (signal) {
            setMapLines({
              signal: train.TrainNoLocal,
              lines: [
                {
                  index: 0,
                  color: "#0FF0F0",
                  label: signal.Name,
                  coords: [
                    [train.TrainData.Latitude, train.TrainData.Longitude],
                    [signal.Location.Y, signal.Location.X],
                  ],
                },
              ],
            });
          } else {
            setMapLines(null);
          }
        }
      }
    }
  }, [map, selectedTrain, setMapLines, showLineToNextSignal, trains, useAltTracking, focused, reduceBackgroundUpdates]);

  return (
    selectedTrain &&
    selectedTrainData && (
      <Sheet
        variant="outlined"
        sx={(theme) => ({
          p: isCollapsed ? 1 : 2,
          mr: 1,
          borderRadius: "var(--joy-radius-sm)",
          // fix for the attribution overlapping on small screens
          [theme.breakpoints.down("lg")]: {
            mb: 3,
          },
          [theme.breakpoints.down("md")]: {
            mb: 5,
          },
          [theme.breakpoints.down("sm")]: {
            mb: 7,
          },
        })}>
        <Suspense fallback={<Loading />}>
          <TrainMarkerPopup
            train={selectedTrainData}
            userData={selectedTrainUserData}
            showTrainRouteButton
            isCollapsed={isCollapsed}
            onToggleCollapse={() => setIsCollapsed((isCollapsed) => !isCollapsed)}
          />
        </Suspense>
      </Sheet>
    )
  );
};

export default SelectedTrainInfo;
