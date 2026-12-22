import { useCallback, useEffect, useMemo, useState } from "react";

import UnplayableStations from "../assets/unplayable-stations.json";
import { dataProvider } from "../utils/data-manager";
import { SimplifiedTimtableEntry } from "../utils/types";

/**
 * The neighbouring stations to show: without the station's own sub-stations and the ignored ones, and without the
 * stopping points unless nothing else is left.
 */
const filterNeighbours = (names: (string | null | undefined)[], ownStations: string[]): string => {
  const outside = [...new Set(names)].filter((x): x is string => !!x && !ownStations.includes(x));
  const dispatched = outside.filter((x) => UnplayableStations.some((station) => station.Name === x));
  return (dispatched.length > 0 ? dispatched : outside).join(",\n");
};

const useStationTimetableEntries = (mainStation: string) => {
  // the last fetched timetable and the station it's for: the previous station's stays while the next one loads
  const [result, setResult] = useState<{ station: string; entries: SimplifiedTimtableEntry[] | null } | null>(null);
  const stationTimetable = mainStation ? (result?.entries ?? null) : null;
  const loading = !!mainStation && result?.station !== mainStation;

  const subStations = useMemo(() => {
    return UnplayableStations.find((station) => station.Name === mainStation)?.SubStations || [];
  }, [mainStation]);

  const ignoredStations = useMemo(() => {
    // the sub-stations' too: the stopping points beyond a sub-station are only in its own list, without them the next
    // station of a local train would be a stopping point
    const ignored = UnplayableStations.filter(
      (station) => station.Name === mainStation || subStations.includes(station.Name),
    ).flatMap((station) => station.IgnoredStations ?? []);
    return [...new Set(ignored)].filter((name) => name !== mainStation && !subStations.includes(name));
  }, [mainStation, subStations]);

  const stationNames = useMemo(
    () => [mainStation, ...subStations, ...ignoredStations],
    [mainStation, subStations, ignoredStations],
  );

  const processStationEntries = useCallback(
    (mainStationEntries: SimplifiedTimtableEntry[], subStationEntriesArrays: (SimplifiedTimtableEntry[] | null)[]) => {
      // Create a copy to avoid mutating the original data
      const processedEntries = [...mainStationEntries];

      const validSubStationEntries = subStationEntriesArrays.filter(Boolean).flat() as SimplifiedTimtableEntry[];

      if (validSubStationEntries.length === 0) return processedEntries;

      const mainStationMap = new Map<string, SimplifiedTimtableEntry>();
      for (const entry of processedEntries) {
        mainStationMap.set(entry.trainNoLocal, entry);
      }

      validSubStationEntries.sort((a, b) => a.trainNoLocal.localeCompare(b.trainNoLocal) || b.index - a.index);

      for (const subStationEntry of validSubStationEntries) {
        const mainStationEntry = mainStationMap.get(subStationEntry.trainNoLocal);

        if (!mainStationEntry) {
          // Add as new entry with note
          const newEntry = { ...subStationEntry, note: subStationEntry.stationName };
          processedEntries.push(newEntry);
          mainStationMap.set(newEntry.trainNoLocal, newEntry);
          continue;
        }

        // Initialize subStationEntries if needed
        mainStationEntry.subStationEntries ||= [];
        mainStationEntry.subStationEntries.push(subStationEntry);
      }

      for (const mainStationEntry of processedEntries) {
        if (!mainStationEntry.subStationEntries?.length) continue;

        mainStationEntry.subStationEntries.sort((a, b) => a.index - b.index);

        // Separate previous and next entries
        const prevStations: string[] = [];
        const nextStations: string[] = [];

        for (const subEntry of mainStationEntry.subStationEntries) {
          if (subEntry.index < mainStationEntry.index && subEntry.previousStation) {
            prevStations.push(subEntry.previousStation);
          } else if (subEntry.index > mainStationEntry.index && subEntry.nextStation) {
            nextStations.push(subEntry.nextStation);
          }
        }

        // Update station connections
        if (prevStations.length > 0) {
          mainStationEntry.previousStation = filterNeighbours(
            [mainStationEntry.previousStation, ...prevStations],
            stationNames,
          );
        }

        if (nextStations.length > 0) {
          mainStationEntry.nextStation = filterNeighbours(
            [mainStationEntry.nextStation, ...nextStations],
            stationNames,
          );
        }

        // Remove subStationEntries if they are ignored
        mainStationEntry.subStationEntries = mainStationEntry.subStationEntries.filter(
          (subEntry) => !ignoredStations.includes(subEntry.stationName),
        );
      }

      return processedEntries;
    },
    [ignoredStations, stationNames],
  );

  useEffect(() => {
    if (!mainStation) {
      return;
    }

    const abortController = new AbortController();

    const fetchTimetableData = async () => {
      try {
        // one request for the station with all its sub-stations, a request each was an N+1
        const results = await dataProvider.getStationTimetables(stationNames);

        if (abortController.signal.aborted) return;

        const [mainStationEntries, ...subStationEntriesArrays] = results;

        if (!mainStationEntries) {
          console.warn(`Main station ${mainStation} not found in timetable entries.`);
          setResult({ station: mainStation, entries: null });
          return;
        }

        const processedEntries = processStationEntries(mainStationEntries, subStationEntriesArrays);
        setResult({ station: mainStation, entries: processedEntries });
      } catch (err) {
        if (!abortController.signal.aborted) {
          console.error("Failed to fetch station timetable data:", err);
          setResult({ station: mainStation, entries: null });
        }
      }
    };

    void fetchTimetableData(); // it handles its errors

    return () => {
      abortController.abort();
    };
  }, [mainStation, stationNames, processStationEntries]);

  return {
    stationTimetable,
    loading,
  };
};

export default useStationTimetableEntries;
