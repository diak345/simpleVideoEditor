import { useEffect, useMemo, useRef, useState } from "react";
import { Arrow, Circle, Layer, Rect, Stage, Text } from "react-konva";
import { TimelineContext, useItem, useRow, useTimelineContext, useTimelineMonitor, type Range, type Span } from "dnd-timeline";
import type { Crop, ExportOverlay } from "./global";

type Timed = { startFrame: number; endFrame: number };
type OverlayBase = { id: string; x: number; y: number } & Timed;
type OverlayItem =
  | (OverlayBase & { type: "text"; text: string; fontSize: number })
  | (OverlayBase & { type: "rect"; width: number; height: number })
  | (OverlayBase & { type: "circle"; radius: number })
  | (OverlayBase & { type: "arrow"; points: number[]; strokeWidth: number });

const MIN_SIZE = 10;

function clampCrop(crop: Crop, maxW: number, maxH: number): Crop {
  const width = Math.max(MIN_SIZE, Math.min(crop.width, maxW));
  const height = Math.max(MIN_SIZE, Math.min(crop.height, maxH));
  const x = Math.max(0, Math.min(crop.x, maxW - width));
  const y = Math.max(0, Math.min(crop.y, maxH - height));
  return { x, y, width, height };
}

function toRealCrop(uiCrop: Crop, displayW: number, displayH: number, realW: number, realH: number): Crop {
  const scaleX = realW / displayW;
  const scaleY = realH / displayH;
  return {
    x: Math.round(uiCrop.x * scaleX),
    y: Math.round(uiCrop.y * scaleY),
    width: Math.round(uiCrop.width * scaleX),
    height: Math.round(uiCrop.height * scaleY),
  };
}

function formatPlaybackTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function toRealOverlays(
  overlays: OverlayItem[],
  displayW: number,
  displayH: number,
  realW: number,
  realH: number,
  realCrop: Crop
): ExportOverlay[] {
  const sx = realW / displayW;
  const sy = realH / displayH;
  const ox = realCrop.x;
  const oy = realCrop.y;
  return overlays.map((item) => {
    if (item.type === "text") {
      return {
        type: "text",
        x: Math.round(item.x * sx) - ox,
        y: Math.round(item.y * sy) - oy,
        text: item.text,
        fontSize: Math.max(8, Math.round(item.fontSize * ((sx + sy) / 2))),
        start: item.startFrame,
        end: item.endFrame,
      };
    }
    if (item.type === "rect") {
      return {
        type: "rect",
        x: Math.round(item.x * sx) - ox,
        y: Math.round(item.y * sy) - oy,
        width: Math.round(item.width * sx),
        height: Math.round(item.height * sy),
        start: item.startFrame,
        end: item.endFrame,
      };
    }
    if (item.type === "circle") {
      return {
        type: "circle",
        x: Math.round(item.x * sx) - ox,
        y: Math.round(item.y * sy) - oy,
        radius: Math.round(item.radius * ((sx + sy) / 2)),
        start: item.startFrame,
        end: item.endFrame,
      };
    }
    return {
      type: "arrow",
      x: Math.round(item.x * sx) - ox,
      y: Math.round(item.y * sy) - oy,
      points: [0, 0, Math.round((item.points[2] ?? 0) * sx), Math.round((item.points[3] ?? 0) * sy)],
      strokeWidth: Math.max(1, Math.round(item.strokeWidth * ((sx + sy) / 2))),
      start: item.startFrame,
      end: item.endFrame,
    };
  });
}

type TrimFrames = { inFrame: number; outFrame: number };

const secToFrame = (sec: number, fps: number) => Math.max(0, Math.round(sec * fps));
const frameToSec = (frame: number, fps: number) => frame / Math.max(fps, 1);

function clampTrim(trim: TrimFrames, durationFrames: number): TrimFrames {
  const inFrame = Math.max(0, Math.min(Math.round(trim.inFrame), Math.max(durationFrames - 1, 0)));
  const outFrame = Math.max(inFrame + 1, Math.min(Math.round(trim.outFrame), Math.max(durationFrames, 1)));
  return { inFrame, outFrame };
}

function isVisible(item: Timed, currentFrame: number): boolean {
  return currentFrame >= item.startFrame && currentFrame <= item.endFrame;
}

function TimelineRow(props: { rowId: string; label: string; itemId: string; span: Span; selected?: boolean; onSelect: () => void }) {
  const row = useRow({ id: props.rowId });
  const item = useItem({ id: props.itemId, span: props.span });
  return (
    <div style={row.rowWrapperStyle}>
      <div style={{ ...row.rowSidebarStyle, alignItems: "center", padding: "0 8px", background: "rgba(255,255,255,0.06)", borderRight: "1px solid rgba(255,255,255,0.12)" }}>
        {props.label}
      </div>
      <div ref={row.setNodeRef} style={{ ...row.rowStyle, height: 36, borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
        <div ref={item.setNodeRef} {...item.listeners} {...item.attributes} style={{ ...item.itemStyle, top: 4, height: 28 }} onClick={props.onSelect}>
          <div style={{ ...item.itemContentStyle, background: props.selected ? "#f0c14b" : "#15b8a6", color: "#062726", borderRadius: 4, padding: "0 8px", fontSize: 12, alignItems: "center", display: "flex" }}>
            {props.label}
          </div>
        </div>
      </div>
    </div>
  );
}

function TimelineView(props: {
  durationFrames: number;
  overlays: OverlayItem[];
  selectedOverlayId: string | null;
  onSelectOverlay: (id: string | null) => void;
  onTrimChange: (trim: TrimFrames) => void;
  onOverlaySpanChange: (id: string, span: Span) => void;
  currentFrame: number;
  onSeekFrame: (f: number) => void;
  fps: number;
}) {
  const { setTimelineRef, style } = useTimelineContext();

  useTimelineMonitor({
    onDragEnd: (event) => {
      const updatedSpan = (event.active.data.current as { getSpanFromDragEvent?: (e: unknown) => Span | null }).getSpanFromDragEvent?.(event);
      if (!updatedSpan) return;
      const id = String(event.active.id);
      if (id === "trim-item") {
        props.onTrimChange(clampTrim({ inFrame: updatedSpan.start, outFrame: updatedSpan.end }, props.durationFrames));
      } else if (id.startsWith("overlay-item-")) {
        props.onOverlaySpanChange(id.replace("overlay-item-", ""), updatedSpan);
      }
    },
    onResizeEnd: (event) => {
      const updatedSpan = (event.active.data.current as { getSpanFromResizeEvent?: (e: unknown) => Span | null }).getSpanFromResizeEvent?.(event);
      if (!updatedSpan) return;
      const id = String(event.active.id);
      if (id === "trim-item") {
        props.onTrimChange(clampTrim({ inFrame: updatedSpan.start, outFrame: updatedSpan.end }, props.durationFrames));
      } else if (id.startsWith("overlay-item-")) {
        props.onOverlaySpanChange(id.replace("overlay-item-", ""), updatedSpan);
      }
    },
  });

  const cursorPercent = props.durationFrames > 0 ? (props.currentFrame / props.durationFrames) * 100 : 0;

  return (
    <div className="timeline">
      <div ref={setTimelineRef} style={{ ...style, border: "1px solid rgba(255,255,255,0.16)", borderRadius: 8, overflow: "hidden" }}>
        <div
          style={{
            position: "absolute",
            left: `${cursorPercent}%`,
            top: 0,
            bottom: 0,
            width: 2,
            background: "#ff6b6b",
            zIndex: 20,
            pointerEvents: "none",
          }}
        />
        {props.overlays.map((item, idx) => (
          <TimelineRow
            key={item.id}
            rowId={`overlay-row-${item.id}`}
            itemId={`overlay-item-${item.id}`}
            span={{ start: item.startFrame, end: item.endFrame }}
            label={item.type}
            selected={props.selectedOverlayId === item.id}
            onSelect={() => props.onSelectOverlay(item.id)}
          />
        ))}
      </div>
      <div style={{ marginTop: 8 }}>
        <input type="range" min={0} max={Math.max(props.durationFrames, 1)} step={1} value={Math.min(props.currentFrame, props.durationFrames)} onChange={(e) => props.onSeekFrame(Number(e.target.value))} disabled={props.durationFrames <= 0} />
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={() => props.onSeekFrame(Math.max(0, props.currentFrame - 1))}>-1f</button>
          <button onClick={() => props.onSeekFrame(Math.min(props.durationFrames, props.currentFrame + 1))}>+1f</button>
          <div>再生位置: f{props.currentFrame} ({frameToSec(props.currentFrame, props.fps).toFixed(2)}s / {cursorPercent.toFixed(1)}%)</div>
        </div>
      </div>
    </div>
  );
}

export function App() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoPath, setVideoPath] = useState("");
  const [videoUrl, setVideoUrl] = useState("");
  const [display, setDisplay] = useState({ width: 960, height: 540 });
  const [realSize, setRealSize] = useState({ width: 0, height: 0, duration: 0 });
  const [crop, setCrop] = useState<Crop | null>(null);
  const [fps, setFps] = useState(30);
  const [timelineOriginSec, setTimelineOriginSec] = useState(0);
  const [trim, setTrim] = useState<TrimFrames>({ inFrame: 0, outFrame: 1 });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [overlayItems, setOverlayItems] = useState<OverlayItem[]>([]);
  const [drawingStart, setDrawingStart] = useState<{ x: number; y: number } | null>(null);
  const [currentFrame, setCurrentFrame] = useState(0);
  const [selectedOverlayId, setSelectedOverlayId] = useState<string | null>(null);
  const [drawMode, setDrawMode] = useState<"none" | "crop" | "arrow" | "rect" | "circle">("none");
  const [drawingArrowId, setDrawingArrowId] = useState<string | null>(null);
  const [drawingShapeId, setDrawingShapeId] = useState<string | null>(null);
  const [timelineRange, setTimelineRange] = useState<Range>({ start: 0, end: 300 });
  const [historyIndex, setHistoryIndex] = useState(0);
  const historyRef = useRef<Array<{ crop: Crop | null; trim: TrimFrames; overlays: OverlayItem[] }>>([
    { crop: null, trim: { inFrame: 0, outFrame: 1 }, overlays: [] },
  ]);
  const lastUiTimeRef = useRef(0);

  const pushHistory = (next: { crop: Crop | null; trim: TrimFrames; overlays: OverlayItem[] }) => {
    const prev = historyRef.current[historyIndex];
    if (JSON.stringify(prev) === JSON.stringify(next)) return;
    const updated = historyRef.current.slice(0, historyIndex + 1);
    updated.push(next);
    historyRef.current = updated;
    setHistoryIndex(updated.length - 1);
  };

  const applySnapshot = (index: number) => {
    const snap = historyRef.current[index];
    if (!snap) return;
    setCrop(snap.crop);
    setTrim(snap.trim);
    setOverlayItems(snap.overlays);
    setHistoryIndex(index);
  };

  const realCrop = useMemo(() => {
    if (!crop || realSize.width === 0 || realSize.height === 0) return null;
    return toRealCrop(crop, display.width, display.height, realSize.width, realSize.height);
  }, [crop, display, realSize]);

  const selectedOverlay = useMemo(() => overlayItems.find((x) => x.id === selectedOverlayId) ?? null, [overlayItems, selectedOverlayId]);
  useEffect(() => {
    if (!videoRef.current || !videoUrl) return;
    videoRef.current.load();
  }, [videoUrl]);
  useEffect(() => {
    return () => {
      if (videoUrl.startsWith("blob:")) URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  const openVideo = async () => {
    setError("");
    const result = await window.api.openVideo();
    if (!result) return;
    setVideoPath(result.filePath);
    try {
      const media = await window.api.readForPlayback({ filePath: result.filePath });
      const arrayBuffer = media.bytes.buffer.slice(
        media.bytes.byteOffset,
        media.bytes.byteOffset + media.bytes.byteLength
      ) as ArrayBuffer;
      const blob = new Blob([arrayBuffer], { type: media.mime || "video/mp4" });
      const blobUrl = URL.createObjectURL(blob);
      setVideoUrl(blobUrl);
    } catch (e) {
      setError(e instanceof Error ? `動画読み込み失敗: ${e.message}` : "動画読み込み失敗");
      return;
    }
    setFps(result.fps > 0 ? result.fps : 30);
    setCrop(null);
    setOverlayItems([]);
    setSelectedOverlayId(null);
    setCurrentFrame(0);
    historyRef.current = [{ crop: null, trim: { inFrame: 0, outFrame: 1 }, overlays: [] }];
    setHistoryIndex(0);
  };

  const onLoadedMetadata = () => {
    const v = videoRef.current;
    if (!v) return;
    const w = v.videoWidth;
    const h = v.videoHeight;
    const duration = v.duration || 0;
    const origin = Number.isFinite(v.currentTime) ? Math.max(0, v.currentTime) : 0;
    const maxW = 960;
    const scale = Math.min(1, maxW / w);
    const dW = Math.round(w * scale);
    const dH = Math.round(h * scale);
    setDisplay({ width: dW, height: dH });
    setRealSize({ width: w, height: h, duration });
    setTimelineOriginSec(origin);
    const totalFrames = Math.max(1, secToFrame(duration, fps));
    setTrim({ inFrame: 0, outFrame: totalFrames });
    setTimelineRange({ start: 0, end: totalFrames });
  };

  const play = async () => {
    const v = videoRef.current;
    if (!v) return;
    const inSec = frameToSec(trim.inFrame, fps);
    const outSec = frameToSec(trim.outFrame, fps);
    if (v.currentTime - timelineOriginSec < inSec || v.currentTime - timelineOriginSec > outSec) {
      v.currentTime = timelineOriginSec + inSec;
    }
    try {
      v.playbackRate = playbackRate;
      await v.play();
    } catch (e) {
      setError(e instanceof Error ? e.message : "再生に失敗しました");
    }
  };

  const pause = () => videoRef.current?.pause();

  const exportVideo = async () => {
    if (!videoPath || !realCrop) return;
    setError("");
    setBusy(true);
    try {
      const out = await window.api.saveVideo();
      if (!out) return;
      const realOverlays = toRealOverlays(overlayItems, display.width, display.height, realSize.width, realSize.height, realCrop).map((o) => ({
        ...o,
        start: frameToSec(o.start, fps),
        end: frameToSec(o.end, fps),
      }));
      await window.api.exportCrop({
        input: videoPath,
        output: out,
        crop: realCrop,
        trim: { inPoint: frameToSec(trim.inFrame, fps), outPoint: frameToSec(trim.outFrame, fps) },
        overlays: realOverlays,
      });
      alert("書き出し完了");
    } catch (e) {
      setError(e instanceof Error ? e.message : "書き出しに失敗しました");
    } finally {
      setBusy(false);
    }
  };

  const resizeFromCorner = (corner: "tl" | "tr" | "bl" | "br", x: number, y: number, commit = false) => {
    if (!crop) return;
    let next = { ...crop };
    if (corner === "tl") {
      next.width += next.x - x;
      next.height += next.y - y;
      next.x = x;
      next.y = y;
    }
    if (corner === "tr") {
      next.width = x - next.x;
      next.height += next.y - y;
      next.y = y;
    }
    if (corner === "bl") {
      next.width += next.x - x;
      next.x = x;
      next.height = y - next.y;
    }
    if (corner === "br") {
      next.width = x - next.x;
      next.height = y - next.y;
    }
    const clamped = clampCrop(next, display.width, display.height);
    setCrop(clamped);
    if (commit) pushHistory({ crop: clamped, trim, overlays: overlayItems });
  };

  const updateOverlayItemPos = (id: string, x: number, y: number, commit = false) => {
    setOverlayItems((prev) => {
      const next = prev.map((item) => (item.id === id ? { ...item, x, y } : item));
      if (commit) pushHistory({ crop, trim, overlays: next });
      return next;
    });
  };

  const updateOverlay = (id: string, updater: (item: OverlayItem) => OverlayItem, commit = true) => {
    setOverlayItems((prev) => {
      const next = prev.map((item) => (item.id === id ? updater(item) : item));
      if (commit) pushHistory({ crop, trim, overlays: next });
      return next;
    });
  };

  const addOverlay = (type: OverlayItem["type"]) => {
    const startAt = Math.max(trim.inFrame, Math.min(currentFrame, trim.outFrame));
    const base: OverlayBase = { id: crypto.randomUUID(), x: 60, y: 60, startFrame: startAt, endFrame: trim.outFrame };
    setSelectedOverlayId(base.id);
    setOverlayItems((s) => {
      let next = s;
      if (type === "text") next = [...s, { ...base, type, text: "Text", fontSize: 28 }];
      if (type === "rect") next = [...s, { ...base, type, width: 160, height: 80 }];
      if (type === "circle") next = [...s, { ...base, type, radius: 40 }];
      if (type === "arrow") next = [...s, { ...base, type, points: [0, 0, 140, 40], strokeWidth: 4 }];
      pushHistory({ crop, trim, overlays: next });
      return next;
    });
  };

  const deleteSelectedOverlay = () => {
    if (!selectedOverlayId) return;
    setOverlayItems((prev) => {
      const next = prev.filter((x) => x.id !== selectedOverlayId);
      pushHistory({ crop, trim, overlays: next });
      return next;
    });
    setSelectedOverlayId(null);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;

      const mod = e.ctrlKey || e.metaKey;
      if (!mod) {
        if (e.key === "Delete" || e.key === "Backspace") {
          e.preventDefault();
          deleteSelectedOverlay();
        }
        return;
      }

      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        applySnapshot(historyIndex - 1);
        return;
      }
      if (k === "z" && e.shiftKey) {
        e.preventDefault();
        applySnapshot(historyIndex + 1);
        return;
      }
      if (k === "t") {
        e.preventDefault();
        addOverlay("text");
        return;
      }
      if (k === "r") {
        e.preventDefault();
        setDrawMode("rect");
        setSelectedOverlayId(null);
        return;
      }
      if (k === "e") {
        e.preventDefault();
        setDrawMode("circle");
        setSelectedOverlayId(null);
        return;
      }
      if (k === "y") {
        e.preventDefault();
        setDrawMode("arrow");
        setSelectedOverlayId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [historyIndex, selectedOverlayId, crop, trim, overlayItems]);

  return (
    <div className="app">
      <div className="header">
        <button onClick={openVideo}>ファイル選択</button>
        <button onClick={() => addOverlay("text")}>Text追加</button>
        <button onClick={() => { setDrawMode("rect"); setSelectedOverlayId(null); }}>四角描画モード</button>
        <button onClick={() => { setDrawMode("circle"); setSelectedOverlayId(null); }}>丸描画モード</button>
        <button onClick={deleteSelectedOverlay} disabled={!selectedOverlayId}>
          選択削除
        </button>
        <button onClick={() => applySnapshot(historyIndex - 1)} disabled={historyIndex <= 0}>Undo</button>
        <button onClick={() => applySnapshot(historyIndex + 1)} disabled={historyIndex >= historyRef.current.length - 1}>Redo</button>
        <button onClick={() => { setDrawMode("arrow"); setSelectedOverlayId(null); }}>矢印描画モード</button>
        <button onClick={() => setDrawMode((v) => (v === "crop" ? "none" : "crop"))}>{drawMode === "crop" ? "クロップ描画OFF" : "クロップ描画ON"}</button>
        <span>mode: {drawMode}</span>
        <span>{videoPath || "未選択"}</span>
      </div>

      <div className="canvas-area" style={{ width: display.width, height: display.height }}>
        {videoUrl && (
          <video
            ref={videoRef}
            src={videoUrl}
            onLoadedMetadata={onLoadedMetadata}
            onError={() => {
              const mediaError = videoRef.current?.error;
              setError(`動画読み込みエラー: code=${mediaError?.code ?? "unknown"} message=${mediaError?.message ?? "unknown"}`);
            }}
            onTimeUpdate={() => {
              const t = videoRef.current?.currentTime ?? 0;
              const relativeSec = Math.max(0, t - timelineOriginSec);
              const f = secToFrame(relativeSec, fps);
              const now = performance.now();
              if (now - lastUiTimeRef.current > 33) {
                setCurrentFrame(f);
                lastUiTimeRef.current = now;
              }
              if (f > trim.outFrame && videoRef.current) {
                videoRef.current.pause();
              }
            }}
            style={{ width: display.width, height: display.height }}
          />
        )}
        <Stage
          width={display.width}
          height={display.height}
          className="overlay-stage"
          onMouseDown={(e) => {
            if (!videoUrl) return;
            const stage = e.target.getStage();
            const p = stage?.getPointerPosition();
            if (!p) return;
            if (drawMode === "crop") {
              if (e.target !== stage) return;
              setDrawingStart(p);
              setCrop({ x: p.x, y: p.y, width: MIN_SIZE, height: MIN_SIZE });
              return;
            }
            if (drawMode === "arrow") {
              // 矢印モードでは要素上のクリック開始も許可する
              const id = crypto.randomUUID();
              setDrawingArrowId(id);
              setSelectedOverlayId(id);
              const startAt = Math.max(trim.inFrame, Math.min(currentFrame, trim.outFrame));
              setOverlayItems((s) => [
                ...s,
                { id, type: "arrow", x: p.x, y: p.y, points: [0, 0, MIN_SIZE, 0], strokeWidth: 4, startFrame: startAt, endFrame: trim.outFrame },
              ]);
              return;
            }
            if (drawMode === "rect") {
              const id = crypto.randomUUID();
              setDrawingShapeId(id);
              setSelectedOverlayId(id);
              const startAt = Math.max(trim.inFrame, Math.min(currentFrame, trim.outFrame));
              setOverlayItems((s) => [
                ...s,
                { id, type: "rect", x: p.x, y: p.y, width: MIN_SIZE, height: MIN_SIZE, startFrame: startAt, endFrame: trim.outFrame },
              ]);
              return;
            }
            if (drawMode === "circle") {
              const id = crypto.randomUUID();
              setDrawingShapeId(id);
              setSelectedOverlayId(id);
              const startAt = Math.max(trim.inFrame, Math.min(currentFrame, trim.outFrame));
              setOverlayItems((s) => [
                ...s,
                { id, type: "circle", x: p.x, y: p.y, radius: MIN_SIZE, startFrame: startAt, endFrame: trim.outFrame },
              ]);
            }
          }}
          onMouseMove={(e) => {
            const p = e.target.getStage()?.getPointerPosition();
            if (!p) return;
            if (drawingStart && drawMode === "crop") {
              const x = Math.min(drawingStart.x, p.x);
              const y = Math.min(drawingStart.y, p.y);
              const width = Math.abs(p.x - drawingStart.x);
              const height = Math.abs(p.y - drawingStart.y);
              setCrop(clampCrop({ x, y, width, height }, display.width, display.height));
              return;
            }
            if (drawingArrowId && drawMode === "arrow") {
              setOverlayItems((prev) =>
                prev.map((item) => item.id === drawingArrowId && item.type === "arrow"
                  ? { ...item, points: [0, 0, p.x - item.x, p.y - item.y] }
                  : item
                )
              );
              return;
            }
            if (drawingShapeId && drawMode === "rect") {
              setOverlayItems((prev) =>
                prev.map((item) => item.id === drawingShapeId && item.type === "rect"
                  ? { ...item, width: Math.max(MIN_SIZE, p.x - item.x), height: Math.max(MIN_SIZE, p.y - item.y) }
                  : item
                )
              );
              return;
            }
            if (drawingShapeId && drawMode === "circle") {
              setOverlayItems((prev) =>
                prev.map((item) => {
                  if (item.id !== drawingShapeId || item.type !== "circle") return item;
                  const dx = p.x - item.x;
                  const dy = p.y - item.y;
                  const radius = Math.max(MIN_SIZE, Math.round(Math.sqrt(dx * dx + dy * dy)));
                  return { ...item, radius };
                })
              );
            }
          }}
          onMouseUp={() => {
            setDrawingStart(null);
            if (drawingArrowId) {
              pushHistory({ crop, trim, overlays: overlayItems });
              setDrawingArrowId(null);
              setDrawMode("none");
            } else if (drawingShapeId) {
              pushHistory({ crop, trim, overlays: overlayItems });
              setDrawingShapeId(null);
              setDrawMode("none");
            }
          }}
        >
          <Layer>
            {!!videoUrl && <Rect x={0} y={0} width={display.width} height={display.height} fill="rgba(0,0,0,0.08)" listening={false} />}

            {crop && (
              <>
                <Rect
                  x={crop.x}
                  y={crop.y}
                  width={crop.width}
                  height={crop.height}
                  stroke="#15b8a6"
                  strokeWidth={2}
                  fill="rgba(0,0,0,0)"
                  draggable={drawMode === "crop"}
                  onDragMove={(e) => {
                    if (drawMode !== "crop") return;
                    const n = clampCrop({ ...crop, x: e.target.x(), y: e.target.y() }, display.width, display.height);
                    setCrop(n);
                    // commit on drag end only
                  }}
                  onDragEnd={(e) => {
                    if (drawMode !== "crop") return;
                    const n = clampCrop({ ...crop, x: e.target.x(), y: e.target.y() }, display.width, display.height);
                    setCrop(n);
                    pushHistory({ crop: n, trim, overlays: overlayItems });
                  }}
                />
                {drawMode === "crop" && ([
                  ["tl", crop.x, crop.y],
                  ["tr", crop.x + crop.width, crop.y],
                  ["bl", crop.x, crop.y + crop.height],
                  ["br", crop.x + crop.width, crop.y + crop.height],
                ] as const).map(([key, x, y]) => (
                  <Rect
                    key={key}
                    x={x - 6}
                    y={y - 6}
                    width={12}
                    height={12}
                    fill="#15b8a6"
                    draggable
                    onDragMove={(e) => resizeFromCorner(key, e.target.x() + 6, e.target.y() + 6, false)}
                    onDragEnd={(e) => resizeFromCorner(key, e.target.x() + 6, e.target.y() + 6, true)}
                  />
                ))}
              </>
            )}

            {overlayItems.filter((item) => isVisible(item, currentFrame)).map((item) => {
              if (item.type === "text") {
                return <Text key={item.id} x={item.x} y={item.y} text={item.text} fontSize={item.fontSize} fill="#fff" draggable onMouseDown={() => setSelectedOverlayId(item.id)} onTap={() => setSelectedOverlayId(item.id)} onDragStart={() => setSelectedOverlayId(item.id)} onDragMove={(e) => updateOverlayItemPos(item.id, e.target.x(), e.target.y(), false)} onDragEnd={(e) => updateOverlayItemPos(item.id, e.target.x(), e.target.y(), true)} />;
              }
              if (item.type === "rect") {
                return <Rect key={item.id} x={item.x} y={item.y} width={item.width} height={item.height} stroke="#f0c14b" draggable onMouseDown={() => setSelectedOverlayId(item.id)} onTap={() => setSelectedOverlayId(item.id)} onDragStart={() => setSelectedOverlayId(item.id)} onDragMove={(e) => updateOverlayItemPos(item.id, e.target.x(), e.target.y(), false)} onDragEnd={(e) => updateOverlayItemPos(item.id, e.target.x(), e.target.y(), true)} />;
              }
              if (item.type === "circle") {
                return <Circle key={item.id} x={item.x} y={item.y} radius={item.radius} stroke="#f07167" draggable onMouseDown={() => setSelectedOverlayId(item.id)} onTap={() => setSelectedOverlayId(item.id)} onDragStart={() => setSelectedOverlayId(item.id)} onDragMove={(e) => updateOverlayItemPos(item.id, e.target.x(), e.target.y(), false)} onDragEnd={(e) => updateOverlayItemPos(item.id, e.target.x(), e.target.y(), true)} />;
              }
              return <Arrow key={item.id} x={item.x} y={item.y} points={item.points} stroke="#9ad1d4" fill="#9ad1d4" strokeWidth={item.strokeWidth} hitStrokeWidth={24} pointerLength={8 + item.strokeWidth} pointerWidth={8 + item.strokeWidth} draggable onMouseDown={() => setSelectedOverlayId(item.id)} onTap={() => setSelectedOverlayId(item.id)} onDragStart={() => setSelectedOverlayId(item.id)} onDragMove={(e) => updateOverlayItemPos(item.id, e.target.x(), e.target.y(), false)} onDragEnd={(e) => updateOverlayItemPos(item.id, e.target.x(), e.target.y(), true)} />;
            })}

            {selectedOverlay?.type === "rect" && (
              <>
                {([
                  ["tl", selectedOverlay.x, selectedOverlay.y],
                  ["tr", selectedOverlay.x + selectedOverlay.width, selectedOverlay.y],
                  ["bl", selectedOverlay.x, selectedOverlay.y + selectedOverlay.height],
                  ["br", selectedOverlay.x + selectedOverlay.width, selectedOverlay.y + selectedOverlay.height],
                ] as const).map(([corner, x, y]) => (
                  <Rect
                    key={`rect-handle-${corner}`}
                    x={x - 5}
                    y={y - 5}
                    width={10}
                    height={10}
                    fill="#f0c14b"
                    draggable
                    onDragMove={(e) => {
                      const nx = e.target.x() + 5;
                      const ny = e.target.y() + 5;
                      updateOverlay(selectedOverlay.id, (item) => {
                        if (item.type !== "rect") return item;
                        let { x, y, width, height } = item;
                        if (corner === "tl") {
                          width += x - nx; height += y - ny; x = nx; y = ny;
                        } else if (corner === "tr") {
                          width = nx - x; height += y - ny; y = ny;
                        } else if (corner === "bl") {
                          width += x - nx; x = nx; height = ny - y;
                        } else {
                          width = nx - x; height = ny - y;
                        }
                        return { ...item, x, y, width: Math.max(MIN_SIZE, width), height: Math.max(MIN_SIZE, height) };
                      }, false);
                    }}
                    onDragEnd={(e) => {
                      const nx = e.target.x() + 5;
                      const ny = e.target.y() + 5;
                      updateOverlay(selectedOverlay.id, (item) => {
                        if (item.type !== "rect") return item;
                        let { x, y, width, height } = item;
                        if (corner === "tl") { width += x - nx; height += y - ny; x = nx; y = ny; }
                        else if (corner === "tr") { width = nx - x; height += y - ny; y = ny; }
                        else if (corner === "bl") { width += x - nx; x = nx; height = ny - y; }
                        else { width = nx - x; height = ny - y; }
                        return { ...item, x, y, width: Math.max(MIN_SIZE, width), height: Math.max(MIN_SIZE, height) };
                      }, true);
                    }}
                  />
                ))}
              </>
            )}

            {selectedOverlay?.type === "circle" && (
              <Rect
                x={selectedOverlay.x + selectedOverlay.radius - 5}
                y={selectedOverlay.y - 5}
                width={10}
                height={10}
                fill="#f07167"
                draggable
                onDragMove={(e) => {
                  const hx = e.target.x() + 5;
                  const hy = e.target.y() + 5;
                  const dx = hx - selectedOverlay.x;
                  const dy = hy - selectedOverlay.y;
                  const r = Math.max(MIN_SIZE, Math.round(Math.sqrt(dx * dx + dy * dy)));
                  updateOverlay(selectedOverlay.id, (item) => (item.type === "circle" ? { ...item, radius: r } : item), false);
                }}
                onDragEnd={(e) => {
                  const hx = e.target.x() + 5;
                  const hy = e.target.y() + 5;
                  const dx = hx - selectedOverlay.x;
                  const dy = hy - selectedOverlay.y;
                  const r = Math.max(MIN_SIZE, Math.round(Math.sqrt(dx * dx + dy * dy)));
                  updateOverlay(selectedOverlay.id, (item) => (item.type === "circle" ? { ...item, radius: r } : item), true);
                }}
              />
            )}
          </Layer>
        </Stage>
      </div>

      <div className="controls openscreen-controls">
        <button
          className="play-btn"
          onClick={() => {
            if (videoRef.current?.paused) play();
            else pause();
          }}
          aria-label="play-pause"
        >
          {videoRef.current?.paused === false ? "❚❚" : "▶"}
        </button>
        <span className="time-label">{formatPlaybackTime(frameToSec(currentFrame, fps))}</span>
        <div className="progress-wrap">
          <div className="progress-track">
            <div
              className="progress-fill"
              style={{ width: `${Math.max(0, Math.min(100, (currentFrame / Math.max(1, secToFrame(realSize.duration, fps))) * 100))}%` }}
            />
          </div>
          <input
            type="range"
            min={0}
            max={Math.max(1, secToFrame(realSize.duration, fps))}
            step={1}
            value={Math.min(currentFrame, Math.max(1, secToFrame(realSize.duration, fps)))}
            onChange={(e) => {
              const frame = Number(e.target.value);
              setCurrentFrame(frame);
              if (videoRef.current) videoRef.current.currentTime = timelineOriginSec + frameToSec(frame, fps);
            }}
          />
        </div>
        <span className="time-label">{formatPlaybackTime(realSize.duration)}</span>
        <button onClick={() => { const nf = Math.max(0, currentFrame - 1); setCurrentFrame(nf); if (videoRef.current) videoRef.current.currentTime = timelineOriginSec + frameToSec(nf, fps); }}>-1f</button>
        <button onClick={() => { const nf = Math.min(secToFrame(realSize.duration, fps), currentFrame + 1); setCurrentFrame(nf); if (videoRef.current) videoRef.current.currentTime = timelineOriginSec + frameToSec(nf, fps); }}>+1f</button>
        <button onClick={() => { if (videoRef.current) { videoRef.current.currentTime = timelineOriginSec + frameToSec(trim.inFrame, fps); setCurrentFrame(trim.inFrame); } }}>In</button>
        <button onClick={() => { if (videoRef.current) { videoRef.current.currentTime = timelineOriginSec + frameToSec(trim.outFrame, fps); setCurrentFrame(trim.outFrame); } }}>Out</button>
        <select
          value={playbackRate}
          onChange={(e) => {
            const rate = Number(e.target.value);
            setPlaybackRate(rate);
            if (videoRef.current) videoRef.current.playbackRate = rate;
          }}
        >
          <option value={0.25}>0.25x</option>
          <option value={0.5}>0.5x</option>
          <option value={1}>1x</option>
          <option value={1.5}>1.5x</option>
          <option value={2}>2x</option>
        </select>
        <button disabled={!videoPath || !realCrop || busy} onClick={exportVideo}>{busy ? "書き出し中..." : "書き出し"}</button>
      </div>

      <TimelineContext
        range={timelineRange}
        onRangeChanged={(updater) => setTimelineRange((prev) => updater(prev))}
        onResizeEnd={() => {}}
        sidebarWidth={140}
        rangeGridSizeDefinition={0.1}
      >
        <TimelineView
          durationFrames={Math.max(1, secToFrame(realSize.duration, fps))}
          overlays={overlayItems}
          selectedOverlayId={selectedOverlayId}
          onSelectOverlay={(id) => {
            setSelectedOverlayId(id);
            if (!id) return;
            const item = overlayItems.find((x) => x.id === id);
            if (!item) return;
            const frame = item.startFrame;
            setCurrentFrame(frame);
            if (videoRef.current) {
              videoRef.current.currentTime = timelineOriginSec + frameToSec(frame, fps);
            }
          }}
          onTrimChange={(next) => {
            const clamped = clampTrim(next, Math.max(1, secToFrame(realSize.duration, fps)));
            setTrim(clamped);
            pushHistory({ crop, trim: clamped, overlays: overlayItems });
          }}
          onOverlaySpanChange={(id, span) =>
            setOverlayItems((prev) => {
              const next = prev.map((item) => {
                if (item.id !== id) return item;
                const startFrame = Math.max(0, Math.min(Math.round(span.start), Math.round(span.end) - 1));
                const endFrame = Math.max(startFrame + 1, Math.min(Math.round(span.end), Math.max(1, secToFrame(realSize.duration, fps))));
                return { ...item, startFrame, endFrame };
              });
              pushHistory({ crop, trim, overlays: next });
              return next;
            })
          }
          currentFrame={currentFrame}
          fps={fps}
          onSeekFrame={(f) => {
            const frame = Math.max(0, Math.round(f));
            setCurrentFrame(frame);
            if (videoRef.current) videoRef.current.currentTime = timelineOriginSec + frameToSec(frame, fps);
          }}
        />
      </TimelineContext>

      <div className="timeline">
          <div>オーバーレイ編集</div>
          <select value={selectedOverlayId ?? ""} onChange={(e) => setSelectedOverlayId(e.target.value || null)}>
            <option value="">未選択</option>
            {overlayItems.map((item, idx) => <option key={item.id} value={item.id}>{idx + 1}. {item.type}</option>)}
          </select>
          {!selectedOverlay && <div>編集する要素を選択してください</div>}
          {selectedOverlay && <div>選択中: {selectedOverlay.type}</div>}
          {selectedOverlay?.type === "text" && (
            <>
              <label>Text</label>
              <input value={selectedOverlay.text} onChange={(e) => updateOverlay(selectedOverlay.id, (item) => (item.type === "text" ? { ...item, text: e.target.value } : item))} />
              <label>Font Size</label>
              <input type="number" min={8} max={200} value={selectedOverlay.fontSize} onChange={(e) => updateOverlay(selectedOverlay.id, (item) => (item.type === "text" ? { ...item, fontSize: Number(e.target.value) } : item))} />
            </>
          )}
          {selectedOverlay?.type === "rect" && (
            <>
              <label>Width</label>
              <input type="number" min={1} value={selectedOverlay.width} onChange={(e) => updateOverlay(selectedOverlay.id, (item) => (item.type === "rect" ? { ...item, width: Math.max(1, Number(e.target.value)) } : item))} />
              <label>Height</label>
              <input type="number" min={1} value={selectedOverlay.height} onChange={(e) => updateOverlay(selectedOverlay.id, (item) => (item.type === "rect" ? { ...item, height: Math.max(1, Number(e.target.value)) } : item))} />
            </>
          )}
          {selectedOverlay?.type === "circle" && (
            <>
              <label>Radius</label>
              <input type="number" min={1} value={selectedOverlay.radius} onChange={(e) => updateOverlay(selectedOverlay.id, (item) => (item.type === "circle" ? { ...item, radius: Math.max(1, Number(e.target.value)) } : item))} />
            </>
          )}
          {selectedOverlay?.type === "arrow" && (
            <>
              <label>End X</label>
              <input type="number" value={selectedOverlay.points[2]} onChange={(e) => updateOverlay(selectedOverlay.id, (item) => (item.type === "arrow" ? { ...item, points: [0, 0, Number(e.target.value), item.points[3]] } : item))} />
              <label>End Y</label>
              <input type="number" value={selectedOverlay.points[3]} onChange={(e) => updateOverlay(selectedOverlay.id, (item) => (item.type === "arrow" ? { ...item, points: [0, 0, item.points[2], Number(e.target.value)] } : item))} />
              <label>Stroke</label>
              <input type="number" min={1} max={30} value={selectedOverlay.strokeWidth} onChange={(e) => updateOverlay(selectedOverlay.id, (item) => (item.type === "arrow" ? { ...item, strokeWidth: Math.max(1, Number(e.target.value)) } : item))} />
            </>
          )}
      </div>

      <div className="meta">
        <div>Source: {videoUrl || "-"}</div>
        <div>Video: {realSize.width} x {realSize.height} / {realSize.duration.toFixed(2)}s</div>
        <div>FPS: {fps.toFixed(3)}</div>
        <div>Trim: in=f{trim.inFrame} out=f{trim.outFrame} duration={(trim.outFrame - trim.inFrame)}fr ({frameToSec(trim.outFrame - trim.inFrame, fps).toFixed(2)}s)</div>
        <div>Crop(UI): {crop ? `x=${Math.round(crop.x)} y=${Math.round(crop.y)} w=${Math.round(crop.width)} h=${Math.round(crop.height)}` : "未作成"}</div>
        <div>Crop(Real): {realCrop ? `x=${realCrop.x} y=${realCrop.y} w=${realCrop.width} h=${realCrop.height}` : "-"}</div>
        {error && <pre className="error">{error}</pre>}
      </div>
    </div>
  );
}
