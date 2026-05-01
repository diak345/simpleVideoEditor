import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("api", {
  openVideo: () =>
    ipcRenderer.invoke("dialog:openVideo") as Promise<{ filePath: string; fileUrl: string; fps: number } | null>,
  readForPlayback: (payload: { filePath: string }) =>
    ipcRenderer.invoke("video:readForPlayback", payload) as Promise<{ bytes: Uint8Array; mime: string }>,
  saveVideo: () => ipcRenderer.invoke("dialog:saveVideo") as Promise<string | null>,
  exportCrop: (payload: {
    input: string;
    output: string;
    crop: { x: number; y: number; width: number; height: number };
    trim: { inPoint: number; outPoint: number };
    overlays: Array<
      | { type: "text"; x: number; y: number; text: string; fontSize: number; start: number; end: number }
      | { type: "rect"; x: number; y: number; width: number; height: number; start: number; end: number }
      | { type: "circle"; x: number; y: number; radius: number; start: number; end: number }
      | { type: "arrow"; x: number; y: number; points: number[]; strokeWidth: number; start: number; end: number }
    >;
  }) => ipcRenderer.invoke("ffmpeg:crop", payload) as Promise<{ ok: true }>,
});
