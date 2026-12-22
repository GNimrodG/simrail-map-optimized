import Box from "@mui/joy/Box";
import Chip from "@mui/joy/Chip";
import Tooltip from "@mui/joy/Tooltip";
import Typography from "@mui/joy/Typography";
import { type FunctionComponent } from "react";
import { useTranslation } from "react-i18next";

import type { SimplifiedTimtableEntry } from "../../utils/types";
import ArrowRightIcon from "../icons/arrow-right-solid.svg?react";
import StopTypeDisplay from "../utils/StopTypeDisplay";
import TimeDiffDisplay from "../utils/TimeDiffDisplay";
import TimeDisplay from "../utils/TimeDisplay";

type SubStationEntry = Pick<
  SimplifiedTimtableEntry,
  "index" | "stationName" | "arrivalTime" | "departureTime" | "stopType" | "platform" | "track"
>;

export interface SubStationStripProps {
  entry: SubStationEntry & { note?: string | null; subStationEntries?: SubStationEntry[] };
  /** The timetable index the train is at, undefined when it isn't running. */
  trainIndex: number | undefined;
  /** Whether the train has passed the main station, used when it isn't running. */
  past: boolean;
}

const SubStationItem: FunctionComponent<{ item: SubStationEntry; passed: boolean }> = ({ item, passed }) => {
  const { t } = useTranslation("translation", { keyPrefix: "TrainTimetable" });
  const { stationName, arrivalTime, departureTime } = item;
  const stops = item.stopType !== "NoStopOver";
  const time = departureTime ?? arrivalTime;

  return (
    <Tooltip arrow variant="outlined" title={t(stops ? "SubStation.Stops" : "SubStation.Passes", { stationName })}>
      <Chip
        size="sm"
        variant={stops ? "soft" : "plain"}
        color={stops ? "primary" : "neutral"}
        slotProps={{
          label: {
            sx: {
              "display": "flex",
              "flexWrap": "wrap",
              "alignItems": "center",
              "columnGap": 0.75,
              // the outlined PH/PT has a negative margin, the label would cut off its border
              "& .MuiTypography-root": { mx: 0 },
            },
          },
        }}
        sx={{
          // wraps instead of widening the list on narrow screens
          maxWidth: "100%",
          whiteSpace: "normal",
          opacity: passed ? 0.5 : 1,
          fontFamily: "monospace",
          fontWeight: stops ? "lg" : "sm",
          ...(!stops && { color: "text.tertiary" }),
        }}>
        <span>{stationName}</span>
        {stops && arrivalTime && departureTime ? (
          <>
            <span>
              <TimeDisplay time={arrivalTime} /> - <TimeDisplay time={departureTime} />
            </span>
            <TimeDiffDisplay start={arrivalTime} end={departureTime} />
          </>
        ) : (
          time && <TimeDisplay time={time} />
        )}
        {item.platform && item.track !== null && (
          <span>
            {item.platform}/{item.track}
          </span>
        )}
        {stops ? <StopTypeDisplay stopType={item.stopType} /> : <i>{t("SubStation.NonStop")}</i>}
      </Chip>
    </Tooltip>
  );
};

/**
 * The sub-stations a train goes through around the main station, in travel order: the ones it stops at are highlighted,
 * the ones it runs through are muted and labelled. Nothing when the train has none.
 */
const SubStationStrip: FunctionComponent<SubStationStripProps> = ({ entry, trainIndex, past }) => {
  if (!entry.subStationEntries?.length) return null;

  const items = [entry, ...entry.subStationEntries].sort((a, b) => a.index - b.index);

  return (
    <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.5 }}>
      {items.map((item, i) => (
        <Box key={item.index} sx={{ display: "flex", alignItems: "center", gap: 0.5, minWidth: 0 }}>
          {i > 0 && <ArrowRightIcon style={{ width: 10, height: 10, opacity: 0.5 }} />}
          {/* an entry with a note is a sub-station's: the train doesn't go through the main station */}
          {item === entry && !entry.note ? (
            <Typography level="body-xs" fontFamily="monospace" sx={{ color: "inherit" }}>
              {item.stationName}
            </Typography>
          ) : (
            <SubStationItem item={item} passed={trainIndex === undefined ? past : trainIndex > item.index} />
          )}
        </Box>
      ))}
    </Box>
  );
};

export default SubStationStrip;
