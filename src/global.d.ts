export type Crop = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type TrimRange = {
  inPoint: number;
  outPoint: number;
};

export type ExportOverlay =
  | { type: "text"; x: number; y: number; text: string; fontSize: number; start: number; end: number }
  | { type: "rect"; x: number; y: number; width: number; height: number; start: number; end: number }
  | { type: "circle"; x: number; y: number; radius: number; start: number; end: number }
  | { type: "arrow"; x: number; y: number; points: number[]; strokeWidth: number; start: number; end: number };

declare global {
  interface Window {
    api: {
      openVideo: () => Promise<{ filePath: string; fileUrl: string; fps: number } | null>;
      readForPlayback: (payload: { filePath: string }) => Promise<{ bytes: Uint8Array; mime: string }>;
      saveVideo: () => Promise<string | null>;
      exportCrop: (payload: {
        input: string;
        output: string;
        crop: Crop;
        trim: TrimRange;
        overlays: ExportOverlay[];
      }) => Promise<{ ok: true }>;
    };
  }
}

export {};
