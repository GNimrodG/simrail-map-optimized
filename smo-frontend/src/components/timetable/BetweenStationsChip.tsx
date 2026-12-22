import Chip from "@mui/joy/Chip";
import Stack from "@mui/joy/Stack";
import Tooltip from "@mui/joy/Tooltip";
import Typography from "@mui/joy/Typography";
import { type FunctionComponent } from "react";
import { useTranslation } from "react-i18next";

import InfoIcon from "../icons/InfoIcon";
import type { EntryRenderState } from "./StationTimetableTableView";

export interface BetweenStationsChipProps {
  stations: NonNullable<EntryRenderState["betweenStations"]>;
}

/** The marker of a train that left one of the stations controlled from here and is on its way to the next one. */
const BetweenStationsChip: FunctionComponent<BetweenStationsChipProps> = ({ stations }) => {
  const { t } = useTranslation("translation", { keyPrefix: "TrainTimetable.BetweenStations" });

  return (
    <Tooltip
      arrow
      variant="outlined"
      title={
        <Stack direction="row" spacing={1} alignItems="center">
          <InfoIcon />
          <Typography>{t("Full", { from: stations.from, to: stations.to })}</Typography>
        </Stack>
      }>
      <Chip size="sm" variant="soft" color="primary">
        {t("Short")}
      </Chip>
    </Tooltip>
  );
};

export default BetweenStationsChip;
