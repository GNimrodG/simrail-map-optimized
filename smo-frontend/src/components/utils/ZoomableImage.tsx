import Box from "@mui/joy/Box";
import Button from "@mui/joy/Button";
import ButtonGroup from "@mui/joy/ButtonGroup";
import {
  type FunctionComponent,
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

const MIN_SCALE = 1;
const MAX_SCALE = 12;
const BUTTON_STEP = 1.5;
const DOUBLE_CLICK_SCALE = 3;
/** above this zoom the full-size image is loaded over the preview */
const FULL_SIZE_SCALE = 1.5;

interface View {
  scale: number;
  x: number;
  y: number;
}

const INITIAL_VIEW: View = { scale: 1, x: 0, y: 0 };
/** the last loaded image's aspect ratio: a new viewer starts with it, similar images then don't resize the box */
let lastAspectRatio = 16 / 9;

export interface ZoomableImageProps {
  src: string;
  /** a bigger version of the image, shown once zoomed in */
  fullSrc?: string;
  alt: string;
  maxHeight: string;
}

/** An image that zooms with the mouse wheel, pinch, double click or the buttons, and pans by dragging. */
const ZoomableImage: FunctionComponent<ZoomableImageProps> = ({ src, fullSrc, alt, maxHeight }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>(INITIAL_VIEW);
  const [aspectRatio, setAspectRatio] = useState(lastAspectRatio);
  const [showFull, setShowFull] = useState(false);
  // a new image starts unzoomed, but keeps the last one's aspect ratio until it has loaded: the box doesn't jump
  const [shownSrc, setShownSrc] = useState(src);
  if (shownSrc !== src) {
    setShownSrc(src);
    setView(INITIAL_VIEW);
    setShowFull(false);
  }
  const pointers = useRef(new Map<number, { x: number; y: number }>());

  /** Keeps the image covering the container: no empty space at the edges. */
  const clampView = useCallback((v: View): View => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return v;
    const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale));
    return {
      scale,
      x: Math.min(0, Math.max(rect.width - rect.width * scale, v.x)),
      y: Math.min(0, Math.max(rect.height - rect.height * scale, v.y)),
    };
  }, []);

  /** Zooms by `factor` keeping the point (cx, cy) of the container in place. */
  const zoomAt = useCallback(
    (factor: number, cx: number, cy: number) =>
      setView((v) => {
        const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale * factor));
        const k = scale / v.scale;
        return clampView({ scale, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k });
      }),
    [clampView],
  );

  const zoomAtCenter = useCallback(
    (factor: number) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (rect) zoomAt(factor, rect.width / 2, rect.height / 2);
    },
    [zoomAt],
  );

  // once loaded, the full-size image stays, also after zooming back out
  if (!showFull && view.scale > FULL_SIZE_SCALE) setShowFull(true);

  // React's onWheel is passive, so it can't stop the page from scrolling
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = container.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - rect.left, e.clientY - rect.top);
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const previous = pointers.current.get(e.pointerId);
    if (!previous) return;
    const others = [...pointers.current.entries()].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (others.length === 1) {
      // pinch: zoom by the change of the distance between the two fingers, around their midpoint
      const other = others[0];
      const before = Math.hypot(previous.x - other.x, previous.y - other.y);
      const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      const rect = e.currentTarget.getBoundingClientRect();
      if (before > 0) {
        zoomAt(after / before, (e.clientX + other.x) / 2 - rect.left, (e.clientY + other.y) / 2 - rect.top);
      }
    } else if (others.length === 0) {
      setView((v) => clampView({ ...v, x: v.x + e.clientX - previous.x, y: v.y + e.clientY - previous.y }));
    }
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
  };

  const onDoubleClick = (e: MouseEvent<HTMLDivElement>) => {
    if (view.scale > MIN_SCALE) {
      setView(INITIAL_VIEW);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    zoomAt(DOUBLE_CLICK_SCALE, e.clientX - rect.left, e.clientY - rect.top);
  };

  const imageStyle = {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    objectFit: "contain",
    pointerEvents: "none",
  } as const;

  return (
    <Box sx={{ position: "relative" }}>
      <Box
        ref={containerRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
        sx={{
          "position": "relative",
          "overflow": "hidden",
          "width": "100%",
          aspectRatio,
          maxHeight,
          "background": "black",
          "touchAction": "none",
          "userSelect": "none",
          "cursor": view.scale > MIN_SCALE ? "grab" : "zoom-in",
          "&:active": { cursor: view.scale > MIN_SCALE ? "grabbing" : "zoom-in" },
        }}>
        <Box
          sx={{
            position: "absolute",
            inset: 0,
            transformOrigin: "0 0",
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          }}>
          <img
            src={src}
            alt={alt}
            draggable={false}
            onLoad={(e) => {
              lastAspectRatio = e.currentTarget.naturalWidth / e.currentTarget.naturalHeight;
              setAspectRatio(lastAspectRatio);
            }}
            style={imageStyle}
          />
          {showFull && fullSrc && fullSrc !== src && (
            <img src={fullSrc} alt={alt} draggable={false} style={imageStyle} />
          )}
        </Box>
      </Box>
      <ButtonGroup size="sm" variant="soft" sx={{ position: "absolute", top: 8, right: 8, opacity: 0.9 }}>
        <Button aria-label="Zoom out" disabled={view.scale <= MIN_SCALE} onClick={() => zoomAtCenter(1 / BUTTON_STEP)}>
          −
        </Button>
        <Button aria-label="Reset zoom" onClick={() => setView(INITIAL_VIEW)} sx={{ minWidth: 64 }}>
          {Math.round(view.scale * 100)}%
        </Button>
        <Button aria-label="Zoom in" disabled={view.scale >= MAX_SCALE} onClick={() => zoomAtCenter(BUTTON_STEP)}>
          +
        </Button>
      </ButtonGroup>
    </Box>
  );
};

export default ZoomableImage;
