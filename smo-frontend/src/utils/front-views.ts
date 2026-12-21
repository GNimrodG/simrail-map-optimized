import { useEffect, useState } from "react";

import { sideViewNames } from "./side-views";

// Head-on pictures of the locomotives and units, rendered from the game's models
// (.claude/skills/render-vehicle-thumbnails, render_prefabs.py --front), for the bot trains' markers.
// /assets/fronts/index.json maps the same names as the side views (and each type to one of its pictures) to a file.

const BASE_URL = "/assets/fronts/";

type Manifest = Record<string, string>;

let manifest: Promise<Manifest> | null = null;

function loadFrontViews(): Promise<Manifest> {
  manifest ??= fetch(`${BASE_URL}index.json`)
    .then((response) => (response.ok ? (response.json() as Promise<Manifest>) : {}))
    .catch(() => ({}));
  return manifest;
}

export function findFrontView(manifest: Manifest, vehicle: string): string | null {
  for (const name of sideViewNames(vehicle)) {
    const file = manifest[name];
    if (file) return encodeURI(BASE_URL + file);
  }
  return null;
}

/** The head-on picture of a vehicle (a train's first one), null while loading, without one or when not enabled. */
export function useFrontView(vehicle: string | undefined, enabled: boolean): string | null {
  const [result, setResult] = useState<{ vehicle: string; url: string | null } | null>(null);

  useEffect(() => {
    if (!enabled || !vehicle) return;
    let cancelled = false;
    void loadFrontViews().then((loaded) => {
      if (!cancelled) setResult({ vehicle, url: findFrontView(loaded, vehicle) });
    });
    return () => {
      cancelled = true;
    };
  }, [vehicle, enabled]);

  return enabled && vehicle && result?.vehicle === vehicle ? result.url : null;
}
