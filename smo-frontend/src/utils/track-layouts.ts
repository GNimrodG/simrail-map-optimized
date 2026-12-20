import _trackLayouts from "../assets/track-layouts.json";

export interface TrackLayoutTab {
  /** basic, cctv, speeds or etcs */
  tab: string;
  /** one image per dispatch post: LCS pages also show the remote posts; paths on the wiki */
  images: { preview: string; full?: string }[];
}

/** The wiki's dispatcher track layout images per wiki page, made by scripts/generate-track-layouts.js. */
const TrackLayouts = _trackLayouts as Record<string, TrackLayoutTab[]>;

export const WIKI_ORIGIN = "https://wiki.simrail.eu";

/** The dispatcher track layouts on a wiki page, if it has any. */
export function getTrackLayouts(wikiUrl: string | undefined): TrackLayoutTab[] | null {
  const tabs = wikiUrl ? TrackLayouts[wikiUrl] : undefined;
  return tabs?.length ? tabs : null;
}
