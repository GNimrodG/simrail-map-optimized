import "leaflet/dist/leaflet.css";

import { useHotkeys } from "@mantine/hooks";
import Box from "@mui/joy/Box";
import Stack from "@mui/joy/Stack";
import L from "leaflet";
import { type FunctionComponent, Suspense, useContext, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { MapContainer } from "react-leaflet";
import Control from "react-leaflet-custom-control";

import useBehaviorSubj from "../hooks/useBehaviorSubj";
import { useSetting } from "../hooks/useSetting";
import { lazyChunk } from "../utils/chunk-reload";
import { canOpenConsentSettings } from "../utils/consent";
import { dataProvider } from "../utils/data-manager";
import { goToSignal } from "../utils/geom-utils";
import MapLinesContext from "../utils/map-lines-context";
import { RAILMAP_PLATFORMS, RAILWAY_LAYERS, railwayLayerSource } from "../utils/railway-layers";
import SelectedRouteContext from "../utils/selected-route-context";
import SelectedTrainContext from "../utils/selected-train-context";
import { VERSION } from "../version";
import AutoFollowMe from "./AutoFollowMe";
import AutoZoomHandler from "./AutoZoom";
import BackgroundUpdatesNotification from "./BackgroundUpdatesNotification";
import ErrorBoundary from "./ErrorBoundary";
import GradientLegend from "./GradientLegend";
import LayerMenu from "./LayerMenu";
import Loading from "./Loading";
import LowSpeedWarning from "./LowSpeedWarning";
import MapTimeDisplay from "./MapTimeDisplay";
import SearchBar from "./SearchBar";
import SelectedRouteControl from "./SelectedRouteControl";
import SelectedTrainInfo from "./SelectedTrainInfo";
import ServerRestartWarning from "./ServerRestartWarning";
import ServerSelector from "./ServerSelector";
import SettingsModal from "./settings/SettingsModal";
import SignalOrientationNotification from "./SignalOrientationNotification";
import SimRailApiWarning from "./SimRailApiWarning";
import SpawnListModal from "./spawns/SpawnListModal";
import StatsDisplay from "./StatsDisplay";
import SteamIdSuggestion from "./SteamIdSuggestion";
import SelectedStationTimetableModal from "./timetable/SelectedStationTimetableModal";
import ServerTrainListModal from "./trains/ServerTrainListModal";
import RefreshableTileLayer from "./utils/RefreshableTileLayer";
import ThemeToggle from "./utils/ThemeToggle";
import VersionCheck from "./VersionCheck";

const ActiveSignalsLayer = lazyChunk(() => import("./layers/ActiveSignalsLayer"));
const MapLinesLayer = lazyChunk(() => import("./layers/MapLinesLayer"));
const PassiveSignalsLayer = lazyChunk(() => import("./layers/PassiveSignalsLayer"));
const SelectedTrainRouteLayer = lazyChunk(() => import("./layers/SelectedTrainRouteLayer"));
const StationsLayer = lazyChunk(() => import("./layers/StationsLayer"));
const TrainsLayer = lazyChunk(() => import("./layers/TrainsLayer"));
const UnplayableStationsLayer = lazyChunk(() => import("./layers/UnplayableStationsLayer"));
const StoppingPointsLayer = lazyChunk(() => import("./layers/StoppingPointsLayer"));
const PlayableAreaLayer = lazyChunk(() => import("./layers/PlayableAreaLayer"));
const CrossingsLayer = lazyChunk(() => import("./layers/CrossingsLayer"));
const DependentSignalsLayer = lazyChunk(() => import("./layers/DependentSignalsLayer"));
const ShuntingSignalsLayer = lazyChunk(() => import("./layers/ShuntingSignalsLayer"));
const WhistleSignWarning = lazyChunk(() => import("./WhistleSignWarning"));
const DispatcherSounds = lazyChunk(() => import("./DispatcherSounds"));

function migrateMarkerLayers(layers: string[]) {
  const migratedLayers = layers.flatMap((layer) => {
    if (layer === "stations") return ["bot-stations", "user-stations"];
    if (layer === "trains") return ["bot-trains", "user-trains"];
    return layer;
  });

  return [...new Set(migratedLayers)];
}

const MainMap: FunctionComponent = () => {
  const { t } = useTranslation();
  const { selectedTrain, setSelectedTrain } = useContext(SelectedTrainContext);
  const { selectedRoute, setSelectedRoute } = useContext(SelectedRouteContext);
  const { mapLines, setMapLines } = useContext(MapLinesContext);
  const [alternativeTheme] = useSetting("alternativeTheme");
  const [railwayLayerProvider] = useSetting("railwayLayerProvider");

  const isConnected = useBehaviorSubj(dataProvider.isConnected$);

  const [visibleLayers, setVisibleLayers] = useSetting("visibleLayers");
  const showGradientLegend = visibleLayers.includes("railmap-gradient");
  const [layerOpacities] = useSetting("layerOpacities");
  const [whistleSignWarnings] = useSetting("whistleSignWarnings");
  const [dispatcherSounds] = useSetting("dispatcherSounds");

  const [renderer] = useState(() => new L.Canvas());
  const [map, setMap] = useState<L.Map | null>(null);

  const [panesCreated, setPanesCreated] = useState(false);

  useEffect(() => {
    setVisibleLayers((layers) => {
      const migratedLayers = migrateMarkerLayers(layers);
      return migratedLayers.length === layers.length && migratedLayers.every((layer, index) => layer === layers[index])
        ? layers
        : migratedLayers;
    });
  }, [setVisibleLayers]);

  useEffect(() => {
    if (!map) return;

    // Create custom panes with specific z-indices
    // Default Leaflet panes are between 200-700, so we'll use 400-500 range
    // (except the playable area mask, which darkens the tiles but nothing on top of them)
    map.createPane("playableAreaPane").style.zIndex = "350";
    map.createPane("crossingsPane").style.zIndex = "400";
    map.createPane("passiveSignalsPane").style.zIndex = "401";
    map.createPane("repeaterSignalsPane").style.zIndex = "401";
    map.createPane("distantSignalsPane").style.zIndex = "401";
    map.createPane("shuntingSignalsPane").style.zIndex = "401";
    map.createPane("unplayableStationsPane").style.zIndex = "402";
    map.createPane("stoppingPointsPane").style.zIndex = "403";
    map.createPane("stationsPane").style.zIndex = "404";
    map.createPane("trainsPane").style.zIndex = "405";
    map.createPane("activeSignalsPane").style.zIndex = "406";
    map.createPane("selectedRoutePane").style.zIndex = "407";
    map.createPane("mapLinesPane").style.zIndex = "408";

    // the layers render once the panes exist in Leaflet (an external system, so this is set from the effect)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPanesCreated(true);

    return () => {
      setPanesCreated(false);
    };
  }, [map]);

  useHotkeys([
    [
      "Escape",
      () => {
        setSelectedRoute(null);
        setSelectedTrain(null);
        setMapLines(null);
      },
    ],
  ]);

  const attributions = useMemo(
    () =>
      [
        '&copy; <a href="http://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
        `<a href="https://github.com/GNimrodG/simrail-map-optimized" target="_blank">GitHub</a> (v${VERSION})`,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (globalThis as any).feedback && `<a onclick="globalThis.feedback()" href="#">${t("BugReport")}</a>`,
        `<a href="/privacy-policy.html" target="_blank">${t("PrivacyPolicy.Title")}</a>`,
        canOpenConsentSettings() &&
          `<a onclick="globalThis.zaraz.showConsentModal(); return false" href="#">${t("PrivacyPolicy.CookieSettings")}</a>`,
        'This website is not affiliated with the <a href="https://simrail.eu" target="_blank">SimRail</a> team.',
      ]
        .filter(Boolean)
        .join(" | "),
    [t],
  );

  const panToSignal = (signalName: string) => {
    if (!map) return;

    const signal = dataProvider.signalsData$.value.find((s) => s.Name === signalName);
    if (!signal) return;

    setSelectedTrain(selectedTrain ? { ...selectedTrain, follow: false } : null);
    goToSignal(signal, map);
  };

  const panToTrain = (trainNo: string) => {
    if (!map) return;

    const train = dataProvider.trainsData$.value.find((t) => t.TrainNoLocal === trainNo);
    if (!train) return;

    map.panTo([train.TrainData.Latitude, train.TrainData.Longitude], {
      animate: true,
      duration: 1,
    });
    setSelectedTrain({ trainNo: train.TrainNoLocal, follow: true, paused: false });
  };

  return (
    <>
      {!isConnected && <Loading />}
      <VersionCheck />
      <MapContainer
        ref={setMap}
        center={[51.015482, 19.572143]}
        zoom={8}
        zoomSnap={0.1}
        scrollWheelZoom
        zoomControl={false}
        style={{ height: "100vh", width: "100vw" }}
        renderer={renderer}>
        <RefreshableTileLayer
          className={alternativeTheme ? "alternativemap" : "defaultmap"}
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution={attributions}
        />

        {/* placeholder control */}
        <Control prepend position="topleft">
          <Box sx={{ p: 2, visible: "none" }} />
        </Control>

        {/* Server Select | Search | Time */}
        <Stack
          sx={{
            position: "absolute",
            top: 10,
            left: 10,
            zIndex: 1000,
            maxWidth: "calc(100vw - 4rem)",
            flexWrap: "wrap",
            // the server selector can be taller (restart prediction under it), the others keep their height
            alignItems: "flex-start",
          }}
          useFlexGap
          direction="row"
          spacing={1}>
          <ErrorBoundary location="MainMap - ServerSelector">
            <ServerSelector />
          </ErrorBoundary>
          <ErrorBoundary location="MainMap - SearchBar">
            <SearchBar />
          </ErrorBoundary>
          <ErrorBoundary location="MainMap - MapTimeDisplay">
            <MapTimeDisplay />
          </ErrorBoundary>
          <ErrorBoundary location="MainMap - StatsDisplay">
            {visibleLayers.includes("stats") && <StatsDisplay />}
          </ErrorBoundary>
        </Stack>

        {/* Selected Train Popup */}
        <Control position="bottomleft">
          <ErrorBoundary location="MainMap - SelectedTrainInfo">
            <SelectedTrainInfo />
          </ErrorBoundary>
        </Control>

        <ErrorBoundary location="MainMap - SelectedStationTimetableModal">
          <SelectedStationTimetableModal />
        </ErrorBoundary>

        {/* Layers */}
        {/* ThemeToggle */}
        {/* Settings */}
        <Stack
          sx={{
            position: "absolute",
            top: 10,
            right: 10,
            zIndex: 1000,
          }}
          useFlexGap
          direction="column"
          spacing={1}>
          <LayerMenu visibleLayers={visibleLayers} setVisibleLayers={setVisibleLayers} />

          <ThemeToggle />

          <ServerTrainListModal />

          <SpawnListModal />

          <SettingsModal />
        </Stack>

        {/* Selected Route, the gradient layer's legend */}
        <Control prepend position="bottomright">
          {(mapLines || selectedRoute || showGradientLegend) && (
            <Stack spacing={1} alignItems="flex-end">
              {showGradientLegend && (
                <GradientLegend tileClassName={alternativeTheme ? "alternativelayers" : "defaultmap"} />
              )}

              {selectedRoute && (
                <SelectedRouteControl
                  title={t("SelectedRoute")}
                  value={selectedRoute}
                  valueColor="primary"
                  onValueClick={() => panToTrain(selectedRoute)}
                  onHide={() => setSelectedRoute(null)}
                />
              )}

              {mapLines && (
                <SelectedRouteControl
                  title={t("SignalMarker.ActiveLinesTitle")}
                  value={mapLines.signal}
                  valueColor="success"
                  onValueClick={() => panToSignal(mapLines.signal)}
                  onHide={() => setMapLines(null)}
                />
              )}
            </Stack>
          )}
        </Control>
        {/* Layers */}
        {/* the railway layers (orm-infra, orm-maxspeed, orm-signals, orm-electrification): SimRail Railmap or OpenRailwayMap */}
        {RAILWAY_LAYERS.filter((layer) => visibleLayers.includes(layer)).map((layer) => {
          const { url, attribution } = railwayLayerSource(layer, railwayLayerProvider);
          return (
            <RefreshableTileLayer
              key={layer}
              className={alternativeTheme ? "alternativelayers" : "defaultmap"}
              attribution={attribution}
              url={url}
              opacity={layerOpacities[layer]}
            />
          );
        })}
        {visibleLayers.includes("platforms") && (
          <RefreshableTileLayer
            className={alternativeTheme ? "alternativelayers" : "defaultmap"}
            attribution={RAILMAP_PLATFORMS.attribution}
            url={RAILMAP_PLATFORMS.url}
            opacity={layerOpacities["platforms"]}
          />
        )}

        {panesCreated && (
          <Suspense fallback={<Loading color="success" />}>
            {/* Playable area, Crossings, Stopping points, Stations, Trains, Signals, Active route, Unplayable stations*/}
            {visibleLayers.includes("playable-area") && (
              <ErrorBoundary location="MainMap - PlayableAreaLayer">
                <PlayableAreaLayer />
              </ErrorBoundary>
            )}
            {visibleLayers.includes("crossings") && (
              <ErrorBoundary location="MainMap - CrossingsLayer">
                <CrossingsLayer />
              </ErrorBoundary>
            )}
            {visibleLayers.includes("unplayable-stations") && (
              <ErrorBoundary location="MainMap - UnplayableStationsLayer">
                <UnplayableStationsLayer />
              </ErrorBoundary>
            )}
            {visibleLayers.includes("stoppingpoints") && (
              <ErrorBoundary location="MainMap - StoppingPointsLayer">
                <StoppingPointsLayer />
              </ErrorBoundary>
            )}
            {visibleLayers.includes("passive-signals") && (
              <ErrorBoundary location="MainMap - PassiveSignalsLayer">
                <PassiveSignalsLayer />
              </ErrorBoundary>
            )}
            {visibleLayers.includes("repeater-signals") && (
              <ErrorBoundary location="MainMap - RepeaterSignalsLayer">
                <DependentSignalsLayer type="repeater" />
              </ErrorBoundary>
            )}
            {visibleLayers.includes("distant-signals") && (
              <ErrorBoundary location="MainMap - DistantSignalsLayer">
                <DependentSignalsLayer type="distant" />
              </ErrorBoundary>
            )}
            {visibleLayers.includes("shunting-signals") && (
              <ErrorBoundary location="MainMap - ShuntingSignalsLayer">
                <ShuntingSignalsLayer />
              </ErrorBoundary>
            )}
            {visibleLayers.includes("bot-stations") && (
              <ErrorBoundary location="MainMap - BotStationsLayer">
                <StationsLayer markerType="bot" />
              </ErrorBoundary>
            )}
            {visibleLayers.includes("user-stations") && (
              <ErrorBoundary location="MainMap - UserStationsLayer">
                <StationsLayer markerType="user" />
              </ErrorBoundary>
            )}
            {visibleLayers.includes("bot-trains") && (
              <ErrorBoundary location="MainMap - BotTrainsLayer">
                <TrainsLayer markerType="bot" />
              </ErrorBoundary>
            )}
            {visibleLayers.includes("user-trains") && (
              <ErrorBoundary location="MainMap - UserTrainsLayer">
                <TrainsLayer markerType="user" />
              </ErrorBoundary>
            )}
            {visibleLayers.includes("active-signals") && (
              <ErrorBoundary location="MainMap - ActiveSignalsLayer">
                <ActiveSignalsLayer />
              </ErrorBoundary>
            )}
            {visibleLayers.includes("selected-route") && (
              <ErrorBoundary location="MainMap - SelectedTrainRouteLayer">
                <SelectedTrainRouteLayer />
              </ErrorBoundary>
            )}

            <ErrorBoundary location="MainMap - MapLinesLayer">
              <MapLinesLayer />
            </ErrorBoundary>
          </Suspense>
        )}

        <Stack sx={{ position: "fixed", top: 0, right: 0, pt: 1, mr: 8, zIndex: 1000 }} spacing={1} alignItems="end">
          <SimRailApiWarning />
          <LowSpeedWarning />
          <ServerRestartWarning />
          <BackgroundUpdatesNotification />
          <SignalOrientationNotification />
          <SteamIdSuggestion />
        </Stack>
        {whistleSignWarnings && selectedTrain?.follow && (
          <Box sx={{ position: "fixed", bottom: "2.5rem", left: "50%", transform: "translateX(-50%)", zIndex: 1000 }}>
            <ErrorBoundary location="MainMap - WhistleSignWarning">
              <Suspense fallback={null}>
                <WhistleSignWarning />
              </Suspense>
            </ErrorBoundary>
          </Box>
        )}
        {dispatcherSounds && (
          <ErrorBoundary location="MainMap - DispatcherSounds">
            <Suspense fallback={null}>
              <DispatcherSounds />
            </Suspense>
          </ErrorBoundary>
        )}
        <AutoZoomHandler />
        <AutoFollowMe />
      </MapContainer>
    </>
  );
};

export default MainMap;
