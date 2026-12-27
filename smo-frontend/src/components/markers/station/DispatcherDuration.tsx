import Typography from "@mui/joy/Typography";
import { type FunctionComponent, useMemo } from "react";
import { useTranslation } from "react-i18next";

import useNow from "../../../hooks/useNow";

export interface DispatcherDurationProps {
  /** Since when the player has been at the station */
  since: Date | string;
}

const MINUTE = 60 * 1000;

/** How long the dispatcher has been at the station ("On duty for 1 hr 23 min"), kept current. */
const DispatcherDuration: FunctionComponent<DispatcherDurationProps> = ({ since }) => {
  const { t, i18n } = useTranslation("translation", { keyPrefix: "StationMarkerPopup" });
  const now = useNow();

  const formatters = useMemo(() => {
    const unit = (unit: string) => new Intl.NumberFormat(i18n.language, { style: "unit", unit, unitDisplay: "short" });
    return { hour: unit("hour"), minute: unit("minute") };
  }, [i18n.language]);

  // the user's clock may be behind the server's
  const minutes = Math.max(0, Math.floor((now - new Date(since).getTime()) / MINUTE));
  if (Number.isNaN(minutes)) return null;

  let duration: string;
  if (minutes < 1) duration = `< ${formatters.minute.format(1)}`;
  else if (minutes < 60) duration = formatters.minute.format(minutes);
  else duration = `${formatters.hour.format(Math.floor(minutes / 60))} ${formatters.minute.format(minutes % 60)}`;

  return (
    <Typography level="body-sm" color="neutral" noWrap>
      {t("OnDutyFor", { duration })}
    </Typography>
  );
};

export default DispatcherDuration;
