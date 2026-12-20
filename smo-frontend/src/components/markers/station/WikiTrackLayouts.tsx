import Button from "@mui/joy/Button";
import Link from "@mui/joy/Link";
import Modal from "@mui/joy/Modal";
import ModalClose from "@mui/joy/ModalClose";
import Sheet from "@mui/joy/Sheet";
import Stack from "@mui/joy/Stack";
import Tab from "@mui/joy/Tab";
import TabList from "@mui/joy/TabList";
import Tabs from "@mui/joy/Tabs";
import ToggleButtonGroup from "@mui/joy/ToggleButtonGroup";
import Typography from "@mui/joy/Typography";
import { type FunctionComponent, useState } from "react";
import { useTranslation } from "react-i18next";

import { type TrackLayoutTab, WIKI_ORIGIN } from "../../../utils/track-layouts";
import ZoomableImage from "../../utils/ZoomableImage";

export interface WikiTrackLayoutsProps {
  stationName: string;
  wikiUrl: string;
  /** the wiki page's track layouts, from getTrackLayouts */
  tabs: TrackLayoutTab[];
  onClose: () => void;
}

/** The SimRail wiki's dispatcher track layouts of a station, in a window: mount it to open it. */
const WikiTrackLayouts: FunctionComponent<WikiTrackLayoutsProps> = ({ stationName, wikiUrl, tabs, onClose }) => {
  const { t } = useTranslation("translation", { keyPrefix: "StationMarkerPopup" });
  const [selectedTab, setSelectedTab] = useState(0);
  const [selectedPart, setSelectedPart] = useState(0);

  const current = tabs[Math.min(selectedTab, tabs.length - 1)];
  const image = current.images[Math.min(selectedPart, current.images.length - 1)];
  const tabName = t(`TrackLayoutTabs.${current.tab}`, { defaultValue: current.tab });

  return (
    <Modal open onClose={onClose} sx={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
      <Sheet
        variant="outlined"
        sx={{
          borderRadius: "md",
          p: 1,
          boxShadow: "lg",
          position: "relative",
          width: "min(95vw, 2000px)",
          maxHeight: "95vh",
          display: "flex",
          flexDirection: "column",
          gap: 1,
        }}>
        <ModalClose variant="plain" sx={{ position: "absolute", top: 8, right: 8 }} />
        <Typography level="h3" textAlign="center" sx={{ mx: 5 }}>
          {t("TrackLayoutsTitle", { stationName })}
        </Typography>

        {tabs.length > 1 && (
          <Tabs value={selectedTab} onChange={(_e, v) => setSelectedTab(v as number)} sx={{ "--List-radius": "0" }}>
            <TabList>
              {tabs.map(({ tab }, i) => (
                <Tab key={tab} value={i}>
                  {t(`TrackLayoutTabs.${tab}`, { defaultValue: tab })}
                </Tab>
              ))}
            </TabList>
          </Tabs>
        )}

        {current.images.length > 1 && (
          <ToggleButtonGroup
            size="sm"
            value={String(Math.min(selectedPart, current.images.length - 1))}
            onChange={(_e, v) => v !== null && setSelectedPart(Number(v))}>
            {current.images.map(({ preview }, i) => (
              <Button key={preview} value={String(i)}>
                {t("TrackLayoutsPart", { number: i + 1 })}
              </Button>
            ))}
          </ToggleButtonGroup>
        )}

        <ZoomableImage
          src={WIKI_ORIGIN + image.preview}
          fullSrc={WIKI_ORIGIN + (image.full ?? image.preview)}
          alt={`${stationName} - ${tabName}`}
          maxHeight="calc(95vh - 200px)"
        />

        <Stack direction="row" justifyContent="space-between" flexWrap="wrap" columnGap={2}>
          <Typography level="body-xs">
            <Link href={wikiUrl} target="_blank" rel="noopener noreferrer">
              {t("TrackLayoutsSource")}
            </Link>
          </Typography>
          <Typography level="body-xs" color="neutral">
            {t("TrackLayoutsZoomHint")}
          </Typography>
        </Stack>
      </Sheet>
    </Modal>
  );
};

export default WikiTrackLayouts;
