import Sheet from "@mui/joy/Sheet";
import Stack from "@mui/joy/Stack";
import Typography from "@mui/joy/Typography";
import { type FunctionComponent } from "react";
import { useTranslation } from "react-i18next";

import { GRADIENT_CLASSES } from "../utils/railway-layers";

export interface GradientLegendProps {
  /** The tile layer's class: the dark theme recolours the tiles through it, and so the colours here */
  tileClassName: string;
}

/** What the gradient layer's colours and arrows mean. */
const GradientLegend: FunctionComponent<GradientLegendProps> = ({ tileClassName }) => {
  const { t } = useTranslation();

  return (
    <Sheet variant="outlined" sx={{ p: 1, borderRadius: "sm", boxShadow: "sm" }}>
      <Typography level="title-sm">{t("Layers.GradientLegend.Title")}</Typography>
      <Stack spacing={0.25} sx={{ mt: 0.5 }}>
        {GRADIENT_CLASSES.map(({ from, to, color }) => {
          let label = `${from}+`;
          if (to === 0) label = t("Layers.GradientLegend.Flat");
          else if (to === from) label = `${from}`;
          else if (to !== undefined) label = `${from} – ${to}`;

          return (
            <Stack key={from} direction="row" spacing={1} alignItems="center">
              <span
                className={tileClassName}
                style={{ width: 22, height: 5, borderRadius: 3, background: color, flexShrink: 0 }}
              />
              <Typography level="body-xs">{label}</Typography>
            </Stack>
          );
        })}
        <Stack direction="row" spacing={1} alignItems="center">
          <Typography level="body-xs" fontWeight="xl" sx={{ width: 22, textAlign: "center", flexShrink: 0 }}>
            &gt;
          </Typography>
          <Typography level="body-xs">{t("Layers.GradientLegend.Uphill")}</Typography>
        </Stack>
      </Stack>
    </Sheet>
  );
};

export default GradientLegend;
