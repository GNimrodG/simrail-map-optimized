import Autocomplete, { createFilterOptions } from "@mui/joy/Autocomplete";
import { type FunctionComponent, useContext, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMap } from "react-leaflet";

import useBehaviorSubj from "../hooks/useBehaviorSubj";
import { useSetting } from "../hooks/useSetting";
import { dataProvider } from "../utils/data-manager";
import { goToSignal, goToStation, goToStoppingPoint } from "../utils/geom-utils";
import { isStoppingPointOnServer } from "../utils/osm-utils";
import SelectedTrainContext from "../utils/selected-train-context";
import { SignalStatus, Station, StoppingPoint, Train } from "../utils/types";
import { getSpeedColorForSignal, normalizeString } from "../utils/ui";
import ListboxComponent from "./utils/ListBoxComponent";

// much faster than localeCompare in a sort
const nameCollator = new Intl.Collator();

const filterOptions = createFilterOptions<ListItem>({
  ignoreAccents: true,
  ignoreCase: true,
  // the original is included so if the user types the exact name it will be matched
  stringify: (option) => normalizeString(getLabel(option)) + getLabel(option),
});

const SearchBar: FunctionComponent = () => {
  const { t } = useTranslation();
  const map = useMap();
  const { selectedTrain, setSelectedTrain } = useContext(SelectedTrainContext);
  const trains = useBehaviorSubj(dataProvider.trainsData$);
  const stations = useBehaviorSubj(dataProvider.stationsData$);
  const signals = useBehaviorSubj(dataProvider.signalsData$);
  const unplayableStations = useBehaviorSubj(dataProvider.unplayableStations$);

  const [selectedServer] = useSetting("selectedServer");
  const [stoppingPoints, setStoppingPoints] = useState<StoppingPoint[]>([]);

  // loaded when the search is first used, to keep the list out of the initial download
  const loadStoppingPoints = () => {
    if (stoppingPoints.length) return;

    import("../assets/stopping-points.json")
      .then(({ default: stops }) => setStoppingPoints(stops as StoppingPoint[]))
      .catch((e) => console.error("Failed to load the stopping points for the search", e));
  };

  // each group sorted on its own: the trains change every second, sorting the thousands of signals with them took
  // ~15 ms each time
  const trainOptions = useMemo(
    () =>
      (trains
        ?.map((train) => ({ type: "Trains", data: train }))
        .toSorted((a, b) => +a.data.TrainNoLocal - +b.data.TrainNoLocal) || []) as ListItem[],
    [trains],
  );
  const stationOptions = useMemo(
    () =>
      [
        ...(stations
          ?.map((station) => ({ type: "Stations", data: station }))
          .toSorted((a, b) => nameCollator.compare(a.data.Name, b.data.Name)) || []),
        ...(unplayableStations
          ?.map((station) => ({ type: "Stations", data: station }))
          .toSorted((a, b) => nameCollator.compare(a.data.Name, b.data.Name)) || []),
      ] as ListItem[],
    [stations, unplayableStations],
  );
  const stoppingPointOptions = useMemo(
    () =>
      stoppingPoints
        .filter((stop) => isStoppingPointOnServer(stop, selectedServer))
        .map((stop): ListItem => ({ type: "StoppingPoints", data: stop }))
        .toSorted((a, b) => nameCollator.compare(getLabel(a), getLabel(b))),
    [stoppingPoints, selectedServer],
  );
  const signalOptions = useMemo(
    () =>
      (signals
        ?.map((signal) => ({ type: "Signals", data: signal }))
        .toSorted((a, b) => nameCollator.compare(a.data.Name, b.data.Name)) || []) as ListItem[],
    [signals],
  );
  const options = useMemo(
    () => [...trainOptions, ...stationOptions, ...stoppingPointOptions, ...signalOptions],
    [trainOptions, stationOptions, stoppingPointOptions, signalOptions],
  );

  const panToStation = (station: Station) => {
    setSelectedTrain(selectedTrain ? { ...selectedTrain, follow: false } : null);
    goToStation(station, map);
  };

  const panToStoppingPoint = (stop: StoppingPoint) => {
    setSelectedTrain(selectedTrain ? { ...selectedTrain, follow: false } : null);
    goToStoppingPoint(stop, map);
  };

  const panToSignal = (signal: SignalStatus) => {
    setSelectedTrain(selectedTrain ? { ...selectedTrain, follow: false } : null);
    goToSignal(signal, map);
  };

  const panToTrain = (train: Train) => {
    map?.panTo([train.TrainData.Latitude, train.TrainData.Longitude], {
      animate: true,
      duration: 1,
    });
    setSelectedTrain({ trainNo: train.TrainNoLocal, follow: true, paused: false });
  };

  return (
    <Autocomplete
      loading={options.length === 0}
      sx={{ width: "17rem" }}
      inputMode="search"
      placeholder={t("Search")}
      options={options}
      disableListWrap
      filterOptions={filterOptions}
      slots={{
        listbox: ListboxComponent,
      }}
      isOptionEqualToValue={(option, value) => option.type === value?.type && option.data === value?.data}
      renderOption={(props, option) => [{ ...props, color: getColor(option) }, getLabel(option)] as React.ReactNode}
      renderGroup={(params) => params as unknown as React.ReactNode}
      groupBy={(option) => t(getGroupTranslationKey(option.type))}
      getOptionLabel={(option) => getLabel(option)}
      value={null}
      onFocus={loadStoppingPoints}
      onChange={(_e, v) => {
        switch (v?.type) {
          case "Trains":
            panToTrain(v.data);
            break;
          case "Stations":
            panToStation(v.data);
            break;
          case "StoppingPoints":
            panToStoppingPoint(v.data);
            break;
          case "Signals":
            panToSignal(v.data);
            break;
        }
      }}
    />
  );
};

function getGroupTranslationKey(type: ListItem["type"]) {
  switch (type) {
    case "Trains":
    case "Stations":
      return `Layers.Groups.${type.toLowerCase()}`;
    case "StoppingPoints":
      return "Layers.Overlay.stoppingpoints";
    case "Signals":
      return "Layers.Overlay.signals";
  }
}

type ListItem =
  | { type: "Trains"; data: Train }
  | { type: "Stations"; data: Station }
  | { type: "StoppingPoints"; data: StoppingPoint }
  | { type: "Signals"; data: SignalStatus };

function getLabel(option: ListItem) {
  switch (option.type) {
    case "Trains":
      return `${option.data.TrainNoLocal} (${option.data.TrainName})`;
    case "Stations":
      return option.data.Name + (option.data.Prefix ? ` (${option.data.Prefix})` : "");
    case "StoppingPoints":
      return option.data.tags.name;
    case "Signals":
      return option.data.Name;
  }
}

function getColor(option: ListItem) {
  switch (option.type) {
    case "Trains":
      return option.data.TrainData.ControlledBySteamID?.[0] ? "neutral" : "success";
    case "Stations":
      return option.data.DifficultyLevel === -1 || option.data.DispatchedBy?.[0] ? "neutral" : "success";
    case "StoppingPoints":
      return "neutral";
    case "Signals": {
      const train = dataProvider.trainsData$.value?.find((t) => option.data.Trains?.includes(t.TrainNoLocal));
      return option.data.Trains && train
        ? getSpeedColorForSignal(train.TrainData.SignalInFrontSpeed)
        : option.data.TrainsAhead
          ? "danger"
          : option.data.NextSignalWithTrainAhead
            ? "warning"
            : "neutral";
    }
  }
}

export default SearchBar;
