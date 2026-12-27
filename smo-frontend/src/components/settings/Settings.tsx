import Box from "@mui/joy/Box";
import Divider from "@mui/joy/Divider";
import ModalClose from "@mui/joy/ModalClose";
import Option from "@mui/joy/Option";
import Select from "@mui/joy/Select";
import Sheet from "@mui/joy/Sheet";
import Stack from "@mui/joy/Stack";
import Typography from "@mui/joy/Typography";
import { type FunctionComponent } from "react";
import { useTranslation } from "react-i18next";

import { useSetting } from "../../hooks/useSetting";
import { setLanguage, SUPPORTED_LANGUAGES } from "../../i18n";
import { isRailwayLayerProvider, RAILWAY_LAYER_PROVIDERS } from "../../utils/railway-layers";
import LayerOpacitySlider from "./LayerOpacitySlider";
import MySteamIdSetting from "./MySteamIdSetting";
import SettingCheckbox from "./SettingCheckbox";
import SettingSlider from "./SettingSlider";

const TIMETABLE_VIEW_MODE_OPTIONS = ["table", "cards", "grouped", "lastUsed"] as const;

const isTimetableViewModeOption = (value: string): value is (typeof TIMETABLE_VIEW_MODE_OPTIONS)[number] =>
  (TIMETABLE_VIEW_MODE_OPTIONS as readonly string[]).includes(value);

const Settings: FunctionComponent = () => {
  const { t, i18n } = useTranslation("translation", { keyPrefix: "Settings" });
  const [defaultTimetableViewMode, setDefaultTimetableViewMode] = useSetting("stationTimetableDefaultViewMode");
  const timetableViewSelectValue = isTimetableViewModeOption(defaultTimetableViewMode)
    ? defaultTimetableViewMode
    : "table";
  const [railwayLayerProvider, setRailwayLayerProvider] = useSetting("railwayLayerProvider");

  return (
    <Sheet
      variant="outlined"
      sx={{
        maxWidth: 500,
        maxHeight: "90vh",
        overflowY: "auto",
        // overflowY alone makes overflowX auto too, then an opacity slider's value label at 100% (which reaches into
        // the padding) adds a horizontal scrollbar
        overflowX: "hidden",
        borderRadius: "md",
        p: 3,
        boxShadow: "lg",
        position: "relative",
      }}>
      <Box
        sx={(theme) => ({
          position: "sticky",
          top: 0,
          zIndex: 1,
          backgroundColor: theme.palette.background.surface,
          boxShadow: `0px 0px 16px 16px ${theme.palette.background.surface}`,
        })}>
        <Typography component="h2" id="modal-title" level="h3" textColor="inherit" fontWeight="lg" mb={1}>
          {t("Title")}
        </Typography>
        <ModalClose
          variant="plain"
          sx={{
            position: "absolute",
            right: 0,
            top: 0,
          }}
        />
      </Box>

      <Stack direction="column" spacing={0.5}>
        <Typography sx={{ pt: 2 }} level="h4">
          {t("Language")}
        </Typography>
        <Stack direction="column" spacing={1}>
          <Select value={i18n.resolvedLanguage} onChange={(_e, v) => v && setLanguage(v)} size="sm">
            {SUPPORTED_LANGUAGES.map((lang) => (
              <Option key={lang} value={lang}>
                {t("LanguageName", { lng: lang })}
              </Option>
            ))}
          </Select>
        </Stack>
      </Stack>

      <Divider sx={{ mt: 2 }} />

      <Stack direction="column" spacing={0.5}>
        <Typography sx={{ pt: 2 }} level="h4">
          {t("General")}
        </Typography>
        <Stack direction="column" spacing={1}>
          <MySteamIdSetting />
          <SettingCheckbox settingKey="useAltTracking" />
          <SettingCheckbox settingKey="disableSlidingMarkers" />
          <SettingCheckbox settingKey="showTrainHeadings" />
          <SettingCheckbox settingKey="showLocomotivesInMarkers" />
          <SettingCheckbox settingKey="rotateSignalIcons" />
          <SettingCheckbox settingKey="whistleSignWarnings" />
          <SettingCheckbox settingKey="dispatcherSounds" />
          <SettingSlider settingKey="dispatcherSoundVolume" min={0} max={100} step={5} />
          <SettingCheckbox settingKey="disableLowSpeedWarning" />
          <SettingCheckbox settingKey="disableServerRestartWarning" />
          <SettingCheckbox settingKey="reduceBackgroundUpdates" />
          <SettingSlider settingKey="autoZoomLimits" min={100} max={300} step={1} minDistance={20} resettable />
          <SettingCheckbox settingKey="translateStationNames" />
        </Stack>
      </Stack>

      <Divider sx={{ mt: 2 }} />

      <Stack direction="column" spacing={0.5}>
        <Typography sx={{ pt: 2 }} level="h4">
          {t("Timetable")}
        </Typography>
        <Stack direction="column" spacing={1}>
          <Stack spacing={0.5}>
            <Typography level="title-sm">{t("stationTimetableDefaultViewMode.Label")}</Typography>
            <Select
              size="sm"
              value={timetableViewSelectValue}
              onChange={(_event, value) => setDefaultTimetableViewMode(value!)}>
              <Option value="table">{t("stationTimetableDefaultViewMode.Options.table")}</Option>
              <Option value="cards">{t("stationTimetableDefaultViewMode.Options.cards")}</Option>
              <Option value="grouped">{t("stationTimetableDefaultViewMode.Options.grouped")}</Option>
              <Option value="lastUsed">{t("stationTimetableDefaultViewMode.Options.lastUsed")}</Option>
            </Select>
            {t("stationTimetableDefaultViewMode.Description") && (
              <Typography level="body-xs" sx={{ color: "neutral.500" }}>
                {t("stationTimetableDefaultViewMode.Description")}
              </Typography>
            )}
          </Stack>
          <SettingCheckbox settingKey="groupTimetableByLineNumber" />

          <Typography sx={{ pt: 1 }} level="body-lg">
            {t("GroupedView")}
          </Typography>
          <SettingCheckbox settingKey="timetableGroupedHidePassed" />
          <SettingSlider settingKey="timetableGroupedMaxEntriesDefault" min={5} max={50} step={5} />
          <SettingSlider settingKey="timetableGroupedMaxEntriesSmall" min={1} max={20} step={1} />
          <SettingSlider settingKey="timetableGroupedMaxEntriesLarge" min={5} max={50} step={5} />
        </Stack>
      </Stack>

      <Divider sx={{ mt: 2 }} />

      <Stack direction="column" spacing={0.5}>
        <Typography sx={{ pt: 2 }} level="h4">
          {t("RailwayLayers")}
        </Typography>
        <Stack spacing={0.5}>
          <Typography level="title-sm">{t("railwayLayerProvider.Label")}</Typography>
          <Select
            size="sm"
            value={isRailwayLayerProvider(railwayLayerProvider) ? railwayLayerProvider : "railmap"}
            onChange={(_event, value) => value && setRailwayLayerProvider(value)}>
            {RAILWAY_LAYER_PROVIDERS.map((provider) => (
              <Option key={provider} value={provider}>
                {t(`railwayLayerProvider.Options.${provider}`)}
              </Option>
            ))}
          </Select>
          <Typography level="body-xs" sx={{ color: "neutral.500" }}>
            {t("railwayLayerProvider.Description")}
          </Typography>
        </Stack>
      </Stack>

      <Divider sx={{ mt: 2 }} />

      <Stack direction="column" spacing={0.5}>
        <Typography sx={{ pt: 2 }} level="h4">
          {t("LayerOpacity")}
        </Typography>
        <Stack direction="column" spacing={1}>
          <LayerOpacitySlider layerId="orm-infra" layerType="Background" />
          <LayerOpacitySlider layerId="orm-maxspeed" layerType="Background" />
          <LayerOpacitySlider layerId="orm-signals" layerType="Background" />
          <LayerOpacitySlider layerId="orm-electrification" layerType="Background" />
          <LayerOpacitySlider layerId="railmap-gradient" layerType="Background" />
          <LayerOpacitySlider layerId="bot-stations" layerType="Overlay" legacyLayerId="stations" />
          <LayerOpacitySlider layerId="user-stations" layerType="Overlay" legacyLayerId="stations" />
          <LayerOpacitySlider layerId="bot-trains" layerType="Overlay" legacyLayerId="trains" />
          <LayerOpacitySlider layerId="user-trains" layerType="Overlay" legacyLayerId="trains" />
          <LayerOpacitySlider layerId="active-signals" layerType="Overlay" />
          <LayerOpacitySlider layerId="passive-signals" layerType="Overlay" />
          <LayerOpacitySlider layerId="distant-signals" layerType="Overlay" />
          <LayerOpacitySlider layerId="repeater-signals" layerType="Overlay" />
          <LayerOpacitySlider layerId="shunting-signals" layerType="Overlay" />
          <LayerOpacitySlider layerId="selected-route" layerType="Overlay" />
          <LayerOpacitySlider layerId="unplayable-stations" layerType="Overlay" />
          <LayerOpacitySlider layerId="stoppingpoints" layerType="Overlay" />
          <LayerOpacitySlider layerId="crossings" layerType="Overlay" />
          <LayerOpacitySlider layerId="playable-area" layerType="Overlay" />
        </Stack>
      </Stack>

      <Divider sx={{ mt: 2 }} />

      <Stack direction="column" spacing={0.5}>
        <Typography sx={{ pt: 2 }} level="h4">
          {t("TrainWindow")}
        </Typography>
        <Stack direction="column" spacing={1}>
          <SettingCheckbox settingKey="expandScheduleDefault" />
          <SettingCheckbox settingKey="hideTrainPictures" />
          <SettingCheckbox settingKey="showLineToNextSignal" />

          <Typography sx={{ pt: 1 }} level="body-lg">
            {t("CollapsedTrainWindow")}
          </Typography>
          <Stack direction="column" spacing={1}>
            <SettingCheckbox settingKey="showSpeedInfoCollapsed" />
            <SettingCheckbox settingKey="showSignalInfoCollapsed" />
            <SettingCheckbox settingKey="showNextStationInfoCollapsed" />
            <SettingCheckbox settingKey="showDelayInfoCollapsed" />
          </Stack>
        </Stack>
      </Stack>

      <Divider sx={{ mt: 2 }} />

      <Stack direction="column" spacing={0.5}>
        <Typography sx={{ pt: 2 }} level="h4">
          {t("MapTheme")}
        </Typography>
        <Stack direction="column" spacing={1}>
          <SettingCheckbox settingKey="alternativeTheme" />
        </Stack>
      </Stack>
    </Sheet>
  );
};

export default Settings;
