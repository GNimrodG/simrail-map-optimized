import L from "leaflet";
import { type FunctionComponent, useEffect, useRef } from "react";
import { useMap } from "react-leaflet";

export interface RefreshableTileLayerProps {
  className: string;
  url: string;
  attribution: string;
  opacity?: number;
}

const RefreshableTileLayer: FunctionComponent<RefreshableTileLayerProps> = ({
  className,
  url,
  attribution,
  opacity = 1,
}) => {
  const map = useMap();
  const layerRef = useRef<L.TileLayer | null>(null);

  // Only a new url needs a new layer: the class name and the attribution are changed on the existing one below, so a
  // theme or language change (or the translations arriving right after the first render) doesn't drop every tile
  // that's loaded or still loading and request them all again.
  useEffect(() => {
    const layer = L.tileLayer(url, { attribution, className, opacity }).addTo(map);
    layerRef.current = layer;

    return () => {
      map.removeLayer(layer);
      layerRef.current = null;
    };
    // eslint-disable-next-line react-compiler/react-compiler
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, map]);

  useEffect(() => {
    const layer = layerRef.current;
    const previous = layer?.options.className;
    if (!layer || previous === className) return;

    const classes = layer.getContainer()?.classList;
    if (previous) classes?.remove(...previous.split(" ").filter(Boolean));
    if (className) classes?.add(...className.split(" ").filter(Boolean));
    layer.options.className = className;
  }, [className]);

  useEffect(() => {
    const layer = layerRef.current;
    const previous = layer?.options.attribution;
    if (!layer || previous === attribution) return;

    // the control counts its texts, so the old one has to be taken out before the layer forgets it
    if (previous) map.attributionControl?.removeAttribution(previous);
    layer.options.attribution = attribution;
    if (attribution) map.attributionControl?.addAttribution(attribution);
  }, [attribution, map]);

  // update opacity
  useEffect(() => {
    const timeout = setTimeout(() => {
      layerRef.current?.setOpacity(opacity);
    }, 100);

    return () => clearTimeout(timeout);
  }, [opacity]);

  return null;
};

export default RefreshableTileLayer;
