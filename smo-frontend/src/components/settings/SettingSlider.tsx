import Button from "@mui/joy/Button";
import FormControl from "@mui/joy/FormControl";
import FormHelperText from "@mui/joy/FormHelperText";
import FormLabel from "@mui/joy/FormLabel";
import Slider from "@mui/joy/Slider";
import Stack from "@mui/joy/Stack";
import Typography from "@mui/joy/Typography";
import { type FunctionComponent } from "react";
import { useTranslation } from "react-i18next";

import { DEFAULT_SETTINGS, TSettings, useSetting } from "../../hooks/useSetting";
import { FilterFlags } from "../utils/general-utils";

export interface SettingSliderProps {
  settingKey: FilterFlags<TSettings, number | number[]>;
  min: number;
  max: number;
  step: number;
  minDistance?: number;
  /** Shows a button that sets the default value again */
  resettable?: boolean;
}

const SettingSlider: FunctionComponent<SettingSliderProps> = ({
  settingKey: key,
  min,
  max,
  step,
  minDistance,
  resettable,
}) => {
  const { t, i18n } = useTranslation("translation", { keyPrefix: "Settings" });

  const [value, setValue] = useSetting(key);
  const defaultValue = DEFAULT_SETTINGS[key];

  return (
    <FormControl>
      <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
        <FormLabel>
          <Typography level="body-lg">{t(`${key}.Label`)}</Typography>
        </FormLabel>
        {resettable && (
          <Button
            size="sm"
            variant="plain"
            // compared as text: a range's value is a new array after each change
            disabled={String(value) === String(defaultValue)}
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            onClick={() => setValue(defaultValue as unknown as any)}>
            {t("ResetToDefault")}
          </Button>
        )}
      </Stack>
      <Slider
        name={key}
        min={min}
        max={max}
        step={step}
        valueLabelDisplay="auto"
        value={value}
        onChange={(_e, v) => {
          if (minDistance && Array.isArray(v)) {
            if (v[1] - v[0] < minDistance) {
              if (v[0] + minDistance > max) {
                setValue([max - minDistance, max]);
              } else {
                setValue([v[0], v[0] + minDistance]);
              }

              return;
            }
          }

          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          setValue(v as unknown as any);
        }}
      />
      {i18n.exists(`Settings.${key}.Description`) && <FormHelperText>{t(`${key}.Description`)}</FormHelperText>}
    </FormControl>
  );
};

export default SettingSlider;
