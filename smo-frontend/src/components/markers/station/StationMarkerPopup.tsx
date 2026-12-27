import { useLocalStorage } from "@mantine/hooks";
import Box from "@mui/joy/Box";
import Button from "@mui/joy/Button";
import ButtonGroup from "@mui/joy/ButtonGroup";
import Chip from "@mui/joy/Chip";
import Modal from "@mui/joy/Modal";
import ModalClose from "@mui/joy/ModalClose";
import Sheet from "@mui/joy/Sheet";
import Stack from "@mui/joy/Stack";
import Switch from "@mui/joy/Switch";
import Tab from "@mui/joy/Tab";
import Table from "@mui/joy/Table";
import TabList from "@mui/joy/TabList";
import Tabs from "@mui/joy/Tabs";
import Tooltip from "@mui/joy/Tooltip";
import Typography from "@mui/joy/Typography";
import L from "leaflet";
import {
  type FunctionComponent,
  Suspense,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useTransition,
} from "react";
import { Trans, useTranslation } from "react-i18next";
import { useMap } from "react-leaflet";

import _stationLayouts from "../../../assets/station-layouts.json";
import _wikiLinks from "../../../assets/wiki-links.json";
import useSpawnList from "../../../hooks/useSpawnList";
import useStationTimetableEntries from "../../../hooks/useStationTimetableEntries";
import { lazyChunk } from "../../../utils/chunk-reload";
import { dataProvider } from "../../../utils/data-manager";
import { getSignalsForStation, goToSignal, loadStationGeometry } from "../../../utils/geom-utils";
import SelectedStationTimetableContext from "../../../utils/selected-station-timetable-context";
import { getStationPointNames, openSpawnList } from "../../../utils/spawn-list";
import { splitTrailingNumber } from "../../../utils/text";
import { getTrackLayouts } from "../../../utils/track-layouts";
import { OsmTagged, Station, UserProfileResponse } from "../../../utils/types";
import BookOpenIcon from "../../icons/book-open-solid.svg?react";
import ClockIcon from "../../icons/clock-solid.svg?react";
import DiagramIcon from "../../icons/diagram-project-solid.svg?react";
import DrawPolygonIcon from "../../icons/draw-polygon-solid.svg?react";
import EyeSlashIcon from "../../icons/eye-slash-solid.svg?react";
import ImageIcon from "../../icons/image-solid.svg?react";
import InfoIcon from "../../icons/InfoIcon";
import SpawnIcon from "../../icons/spawn.svg?react";
import Loading from "../../Loading";
import SteamProfileDisplay from "../../profile/SteamProfileDisplay";
import XboxProfileDisplay from "../../profile/XboxProfileDisplay";
import SignalSpeedDisplay from "../../utils/SignalSpeedDisplay";
import DispatcherDuration from "./DispatcherDuration";
import RemoteControlStationDisplay from "./RemoteControlStationDisplay";
import WikiTrackLayouts from "./WikiTrackLayouts";

const StationLayout = lazyChunk(() => import("../../StationLayout"));

type StationLayouts = Record<
  string,
  {
    [key: string]: string[];
  } & {
    _defs: Record<string, string[]>;
  }
>;

const StationLayouts = _stationLayouts as unknown as StationLayouts;
const WikiLinks = _wikiLinks as Record<string, string>;

export interface StationMarkerPopupProps {
  station: Station;
  userData: UserProfileResponse | null;
  onClosePopup: () => void;
  /** Has to measure the popup again: Leaflet only sizes it to the content it opens with */
  onContentChange: () => void;
  stationOsmData: OsmTagged | null;
}

const STATION_AREA_MAP = new Map<string, L.Polygon>();

/** Two buttons in a row: their labels stay on one line, a narrow popup widens instead */
const GROUP_SX = { "width": "100%", "& .MuiButton-root": { whiteSpace: "nowrap" } };

/** A solid button colour outside the theme's palettes (white text, a darker shade on hover; disabled stays grey). */
const solidColor = (background: string, hover: string) => ({
  "&:not(.Mui-disabled)": { backgroundColor: background, color: "#fff" },
  "&:not(.Mui-disabled):hover": { backgroundColor: hover },
});

/** Each of the popup's functions in its own colour */
const BUTTON_COLORS = {
  stationLayout: solidColor("#4f46e5", "#4338ca"),
  showStationArea: solidColor("#15803d", "#166534"),
  hideStationArea: solidColor("#b91c1c", "#991b1b"),
  timetable: solidColor("#0f766e", "#115e59"),
  spawnList: solidColor("#c2410c", "#9a3412"),
  trackLayouts: solidColor("#7e22ce", "#6b21a8"),
  wiki: solidColor("#475569", "#334155"),
};

const StationMarkerPopup: FunctionComponent<StationMarkerPopupProps> = ({
  station,
  userData,
  onClosePopup,
  onContentChange,
  stationOsmData,
}) => {
  const { t, i18n } = useTranslation("translation", { keyPrefix: "StationMarkerPopup" });
  const [isPending, startTransition] = useTransition();
  const map = useMap();
  const [stationArea, setStationArea] = useState<L.Polygon | null>(STATION_AREA_MAP.get(station.Id) || null);
  const signals = useMemo(() => getSignalsForStation(station), [station]);

  const [stationLayoutModalOpen, setStationLayoutModalOpen] = useState(false);
  const wikiUrl: string | undefined = WikiLinks[station.Name];
  const trackLayouts = useMemo(() => getTrackLayouts(wikiUrl), [wikiUrl]);
  const [trackLayoutsOpen, setTrackLayoutsOpen] = useState(false);
  const [stationLayoutVariant, setStationLayoutVariant] = useState<string | null>(null);
  const [stationLayoutShowTexts, setStationLayoutShowTexts] = useLocalStorage({
    key: "station-layout-show-texts",
    defaultValue: true,
  });

  const { setSelectedStationTimetable } = useContext(SelectedStationTimetableContext);

  const { stationTimetable, loading: timetableLoading } = useStationTimetableEntries(station.Name);
  const spawnList = useSpawnList();
  // the trains that spawn at or into this station (or its sub-stations) soon
  const upcomingSpawnCount = useMemo(() => {
    const names = getStationPointNames(station.Name);
    return (
      spawnList?.filter((e) => e.status !== "Spawned" && (names.includes(e.border) || names.includes(e.entry)))
        .length ?? 0
    );
  }, [spawnList, station.Name]);

  // after every render: the spawn list, the timetable and the dispatcher's profile arrive after the popup opened
  useLayoutEffect(() => onContentChange());

  const showStationArea = useCallback(() => {
    loadStationGeometry()
      .then(({ getStationGeometry }) => {
        // a second click while the geometry code was loading: the area is already shown
        if (STATION_AREA_MAP.has(station.Id)) return;

        const polygon = L.polygon(getStationGeometry(station), {
          color: "blue",
          fillColor: "#03f",
          fillOpacity: 0.5,
        });

        polygon.addTo(map);

        STATION_AREA_MAP.set(station.Id, polygon);
        setStationArea(polygon);
      })
      .catch((e) => console.error("Failed to show the station area", e));
  }, [station, map]);

  const hideStationArea = useCallback(() => {
    if (stationArea) {
      map.removeLayer(stationArea);
      STATION_AREA_MAP.delete(station.Id);
      setStationArea(null);
    }
  }, [map, station.Id, stationArea]);

  const layoutDefs = useMemo(() => {
    const defs = (station.Name && StationLayouts[station.Name]?._defs) || null;
    if (!defs) return null;

    if (stationLayoutVariant?.endsWith("-inverted")) {
      return Object.fromEntries(
        Object.entries(defs).map(([key, [s1, s2, t, s1l, s2l]]) => [key, [s2, s1, t, s2l, s1l]]),
      );
    }

    return defs;
  }, [station.Name, stationLayoutVariant]);

  const layoutOptions = useMemo(
    () =>
      (station.Name && Object.keys(StationLayouts[station.Name] || {}).filter((x) => !!x && !x.startsWith("_"))) || [],
    [station.Name],
  );

  const layout: string[] | null = useMemo(
    () => (stationLayoutVariant && StationLayouts[station.Name][stationLayoutVariant]) || null,
    [station.Name, stationLayoutVariant],
  );

  return (
    <>
      {isPending && <Loading color="warning" />}
      <Stack alignItems="center" spacing={1}>
        {station.MainImageUrl && <img style={{ width: 300 }} src={station.MainImageUrl} alt={station.Name} />}

        <Typography level="h4" endDecorator={station.Prefix && <Chip>{station.Prefix}</Chip>}>
          {station.Name}
        </Typography>
        {stationOsmData?.tags[`name:${i18n.language}`] &&
          stationOsmData.tags[`name:${i18n.language}`] !== station.Name && (
            <Typography level="title-md" color="neutral">
              {stationOsmData.tags[`name:${i18n.language}`]}
            </Typography>
          )}

        {stationOsmData?.tags.operator && (
          <Typography level="body-sm" color="neutral">
            {stationOsmData.tags.operator}
          </Typography>
        )}

        {station.DifficultyLevel >= 0 ? (
          <Typography>{t("Difficulty", { difficulty: station.DifficultyLevel })}</Typography>
        ) : station.RemoteControlled ? (
          <Typography level="body-lg" color="primary" variant="solid" noWrap>
            {t("RemoteControlled")}
          </Typography>
        ) : (
          <Typography level="body-lg" color="warning" variant="solid" noWrap>
            {t("UnplayableStation")}
          </Typography>
        )}

        <RemoteControlStationDisplay station={station} onClosePopup={onClosePopup} />

        <Stack direction="row" spacing={1} alignItems="center">
          <Typography component="div">{t("SignalCount", { signalCount: signals.length })}</Typography>
          {signals.length !== 0 && (
            <Tooltip
              arrow
              variant="outlined"
              placement="bottom"
              describeChild
              title={
                <Box
                  sx={{
                    maxWidth: "max(20vw, 200px)",
                    height: "min(200px, 90vh)",
                    overflowY: "auto",
                  }}>
                  <Table size="sm" hoverRow stickyHeader>
                    <thead>
                      <tr>
                        <th scope="col">{t("Signal")}</th>
                        <th scope="col">{t("Role")}</th>
                        <th scope="col">{t("Speed")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {signals
                        .toSorted((a, b) => {
                          const nameA = splitTrailingNumber(a.Name);
                          const nameB = splitTrailingNumber(b.Name);
                          if (nameA && nameB) {
                            if (nameA[0] === nameB[0]) {
                              return nameA[1] - nameB[1];
                            }
                            return nameA[0].localeCompare(nameB[0]);
                          }
                          return a.Name.localeCompare(b.Name);
                        })
                        .map((signal) => (
                          <tr
                            style={{ cursor: "pointer" }}
                            key={signal.Name}
                            onClick={() => {
                              onClosePopup();
                              goToSignal(signal, map);
                            }}>
                            <td>{signal.Name}</td>
                            <td>{signal.Role}</td>
                            <td>
                              <Typography>
                                {!!signal.Trains?.length && (
                                  <SignalSpeedDisplay
                                    train={dataProvider.trainsData$.value.find(
                                      (t) => t.TrainNoLocal === signal.Trains![0],
                                    )!}
                                  />
                                )}
                              </Typography>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </Table>
                </Box>
              }>
              <Stack alignItems="center" justifyContent="center">
                <InfoIcon />
              </Stack>
            </Tooltip>
          )}
        </Stack>

        {userData &&
          station.DispatchedBy?.[0]?.SteamId &&
          (station.DispatchedBy?.[0]?.SteamId === "null" ? (
            <XboxProfileDisplay profile={userData} xboxId={station.DispatchedBy[0].XboxId!} />
          ) : (
            <SteamProfileDisplay profile={userData} steamId={station.DispatchedBy[0].SteamId} />
          ))}

        {station.DispatchedBy?.[0]?.Since && <DispatcherDuration since={station.DispatchedBy[0].Since} />}

        {!!layoutDefs && (
          <Button
            fullWidth
            variant="solid"
            startDecorator={<DiagramIcon />}
            sx={BUTTON_COLORS.stationLayout}
            onClick={() => {
              startTransition(() => {
                setStationLayoutVariant(layoutOptions[0]);
                setStationLayoutModalOpen(true);
              });
            }}>
            {t("ShowStationLayout")}
          </Button>
        )}

        {!!signals.length &&
          (stationArea ? (
            <Button
              fullWidth
              variant="solid"
              startDecorator={<EyeSlashIcon />}
              sx={BUTTON_COLORS.hideStationArea}
              onClick={hideStationArea}>
              {t("HideStationArea")}
            </Button>
          ) : (
            <Button
              fullWidth
              variant="solid"
              startDecorator={<DrawPolygonIcon />}
              sx={BUTTON_COLORS.showStationArea}
              onClick={showStationArea}>
              {t("ShowStationArea")}
            </Button>
          ))}

        <ButtonGroup variant="solid" buttonFlex={1} sx={GROUP_SX}>
          <Button
            loading={timetableLoading}
            disabled={!stationTimetable?.length}
            startDecorator={<ClockIcon />}
            sx={BUTTON_COLORS.timetable}
            onClick={() => startTransition(() => setSelectedStationTimetable(station.Name))}>
            {t(stationTimetable && !stationTimetable.length ? "Timetable.UnavailableShort" : "Timetable.Short")}
          </Button>
          {upcomingSpawnCount > 0 && (
            <Button
              startDecorator={<SpawnIcon />}
              sx={BUTTON_COLORS.spawnList}
              onClick={() => {
                openSpawnList(station.Name);
                onClosePopup();
              }}>
              {t("SpawnListShort", { count: upcomingSpawnCount })}
            </Button>
          )}
        </ButtonGroup>

        {wikiUrl && (
          <ButtonGroup variant="solid" buttonFlex={1} sx={GROUP_SX}>
            {trackLayouts && (
              <Button
                startDecorator={<ImageIcon />}
                sx={BUTTON_COLORS.trackLayouts}
                onClick={() => setTrackLayoutsOpen(true)}>
                {t("TrackLayouts")}
              </Button>
            )}
            <Button
              component="a"
              startDecorator={<BookOpenIcon />}
              href={wikiUrl}
              target="_blank"
              sx={{ ...BUTTON_COLORS.wiki, textTransform: "none" }}
              rel="noopener noreferrer">
              {t("WikiLink")}
            </Button>
          </ButtonGroup>
        )}
      </Stack>
      {wikiUrl && trackLayouts && trackLayoutsOpen && (
        <WikiTrackLayouts
          stationName={station.Name}
          wikiUrl={wikiUrl}
          tabs={trackLayouts}
          onClose={() => setTrackLayoutsOpen(false)}
        />
      )}
      {/* Station Layout Modal */}
      <Modal
        hideBackdrop
        open={stationLayoutModalOpen}
        onClose={() =>
          startTransition(() => {
            setStationLayoutModalOpen(false);
            setStationLayoutVariant(null);
          })
        }
        sx={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
        <Sheet
          variant="outlined"
          sx={{
            borderRadius: "md",
            p: 1,
            boxShadow: "lg",
            position: "relative",
          }}>
          {isPending && <Loading color="warning" />}
          <ModalClose
            variant="plain"
            sx={{
              position: "absolute",
              top: (theme) => theme.spacing(1),
              right: (theme) => theme.spacing(1),
            }}
          />
          <Typography level="h3" textAlign="center">
            {t("StationLayoutTitle", { stationName: station.Name })}
          </Typography>

          <Stack direction="row" spacing={1} sx={{ margin: 1 }}>
            <Typography
              component="label"
              endDecorator={
                <Switch
                  disabled={isPending}
                  checked={stationLayoutShowTexts}
                  onChange={(e) => startTransition(() => setStationLayoutShowTexts(e.target.checked))}
                />
              }>
              {t("ShowTexts")}
            </Typography>
          </Stack>

          {layoutOptions.length > 1 && (
            <Tabs
              value={stationLayoutVariant}
              onChange={(_e, v) => startTransition(() => setStationLayoutVariant(v as string))}>
              <TabList>
                {layoutOptions.map((variant) => (
                  <Tab key={variant} disabled={isPending} value={variant}>
                    {t("StationLayout.Names." + (variant.endsWith("-inverted") ? variant.slice(0, -9) : variant))}
                  </Tab>
                ))}
              </TabList>
            </Tabs>
          )}

          <Box
            sx={{
              minWidth: "80vw",
              minHeight: "50vh",
              maxWidth: "90vw",
              maxHeight: "80vh",
              overflow: "scroll",
            }}>
            <Suspense fallback={<Loading color="neutral" />}>
              {layout && layoutDefs && (
                <StationLayout layout={layout} defs={layoutDefs} showText={stationLayoutShowTexts} />
              )}
            </Suspense>
          </Box>
          <Typography level="body-sm">
            <Trans
              i18nKey="StationMarkerPopup.HelpText"
              components={[
                <Typography key="helper-success" color="success" />,
                <Typography key="helper-body-xs" level="body-xs" />,
              ]}
            />
          </Typography>
        </Sheet>
      </Modal>
    </>
  );
};

export default StationMarkerPopup;
