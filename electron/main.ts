import { app, BrowserWindow, dialog, ipcMain, protocol } from "electron";
import { spawn } from "node:child_process";
import { createReadStream, existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

protocol.registerSchemesAsPrivileged([
  { scheme: "local-video", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".mp4") return "video/mp4";
  if (ext === ".mov") return "video/quicktime";
  if (ext === ".avi") return "video/x-msvideo";
  return "application/octet-stream";
}

async function probeFps(filePath: string): Promise<number> {
  return await new Promise((resolve) => {
    const proc = spawn("ffprobe", [
      "-v", "error",
      "-select_streams", "v:0",
      "-show_entries", "stream=r_frame_rate",
      "-of", "default=nw=1:nk=1",
      filePath,
    ], { windowsHide: true });
    let out = "";
    proc.stdout.on("data", (c) => { out += c.toString(); });
    proc.on("close", () => {
      const text = out.trim();
      const m = /^(\d+)\/(\d+)$/.exec(text);
      if (m) {
        const n = Number(m[1]);
        const d = Number(m[2]);
        if (n > 0 && d > 0) return resolve(n / d);
      }
      const asNum = Number(text);
      if (Number.isFinite(asNum) && asNum > 0) return resolve(asNum);
      resolve(30);
    });
    proc.on("error", () => resolve(30));
  });
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false,
    },
  });

  const devServer = process.env.VITE_DEV_SERVER_URL;
  if (devServer) {
    win.loadURL(devServer);
  } else {
    win.loadFile(path.join(__dirname, "../dist/index.html"));
  }
}

app.whenReady().then(() => {
  protocol.handle("local-video", async (request) => {
    const url = new URL(request.url);
    const filePath = decodeURIComponent(url.searchParams.get("path") ?? "");
    if (!filePath || !existsSync(filePath)) {
      return new Response("Not Found", { status: 404 });
    }

    const stat = statSync(filePath);
    const total = stat.size;
    const range = request.headers.get("range");
    const mime = getMimeType(filePath);

    if (!range) {
      const stream = createReadStream(filePath);
      return new Response(Readable.toWeb(stream) as ReadableStream, {
        status: 200,
        headers: {
          "Content-Type": mime,
          "Content-Length": String(total),
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-cache",
        },
      });
    }

    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) {
      return new Response("Invalid Range", { status: 416 });
    }

    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Number(match[2]) : total - 1;
    const safeStart = Math.max(0, Math.min(start, total - 1));
    const safeEnd = Math.max(safeStart, Math.min(end, total - 1));
    const chunkSize = safeEnd - safeStart + 1;
    const stream = createReadStream(filePath, { start: safeStart, end: safeEnd });

    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: 206,
      headers: {
        "Content-Type": mime,
        "Content-Length": String(chunkSize),
        "Content-Range": `bytes ${safeStart}-${safeEnd}/${total}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-cache",
      },
    });
  });

  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

ipcMain.handle("dialog:openVideo", async () => {
  const result = await dialog.showOpenDialog({
    title: "動画を選択",
    properties: ["openFile"],
    filters: [
      { name: "Video", extensions: ["mp4", "mov", "avi"] },
      { name: "All Files", extensions: ["*"] },
    ],
  });

  if (result.canceled || result.filePaths.length === 0) return null;
  const filePath = result.filePaths[0];
  const fps = await probeFps(filePath);
  return {
    filePath,
    fileUrl: `local-video://video?path=${encodeURIComponent(filePath)}`,
    fps,
  };
});

ipcMain.handle("dialog:saveVideo", async () => {
  const result = await dialog.showSaveDialog({
    title: "保存先を選択",
    defaultPath: "cropped.mp4",
    filters: [{ name: "MP4", extensions: ["mp4"] }],
  });
  if (result.canceled || !result.filePath) return null;
  return result.filePath;
});

ipcMain.handle("video:readForPlayback", async (_event, payload: { filePath: string }) => {
  const filePath = payload.filePath;
  if (!existsSync(filePath)) {
    throw new Error(`file not found: ${filePath}`);
  }
  const bytes = readFileSync(filePath);
  return {
    bytes: Uint8Array.from(bytes),
    mime: getMimeType(filePath),
  };
});

ipcMain.handle("ffmpeg:crop", async (_event, payload: {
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
}) => {
  const { input, output, crop, trim, overlays } = payload;
  const filters: string[] = [`crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}`];
  const inPoint = Math.max(0, trim.inPoint);
  const outPoint = Math.max(inPoint + 0.01, trim.outPoint);
  const duration = outPoint - inPoint;

  const escText = (s: string) => s.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'").replace(/,/g, "\\,");
  const enableExpr = (start: number, end: number) => `enable='between(t,${start.toFixed(3)},${end.toFixed(3)})'`;
  const clampLocalTime = (start: number, end: number) => {
    const localStart = Math.max(0, start - inPoint);
    const localEnd = Math.max(localStart + 0.01, end - inPoint);
    return { localStart, localEnd };
  };

  for (const overlay of overlays) {
    const { localStart, localEnd } = clampLocalTime(overlay.start, overlay.end);
    if (localStart > duration) continue;

    if (overlay.type === "text") {
      filters.push(
        `drawtext=text='${escText(overlay.text)}':x=${Math.round(overlay.x)}:y=${Math.round(overlay.y)}:fontsize=${Math.max(8, Math.round(overlay.fontSize))}:fontcolor=white:${enableExpr(localStart, Math.min(localEnd, duration))}`
      );
      continue;
    }

    if (overlay.type === "rect") {
      filters.push(
        `drawbox=x=${Math.round(overlay.x)}:y=${Math.round(overlay.y)}:w=${Math.max(1, Math.round(overlay.width))}:h=${Math.max(1, Math.round(overlay.height))}:color=yellow:t=3:${enableExpr(localStart, Math.min(localEnd, duration))}`
      );
      continue;
    }

    if (overlay.type === "circle") {
      const cx = Math.round(overlay.x);
      const cy = Math.round(overlay.y);
      const r = Math.max(2, Math.round(overlay.radius));
      const thickness = 2;
      for (let deg = 0; deg < 360; deg += 1) {
        const rad = (deg * Math.PI) / 180;
        const x = Math.round(cx + r * Math.cos(rad));
        const y = Math.round(cy + r * Math.sin(rad));
        filters.push(`drawbox=x=${x - Math.floor(thickness / 2)}:y=${y - Math.floor(thickness / 2)}:w=${thickness}:h=${thickness}:color=red:t=fill:${enableExpr(localStart, Math.min(localEnd, duration))}`);
      }
      continue;
    }

    if (overlay.type === "arrow") {
      const x0 = Math.round(overlay.x);
      const y0 = Math.round(overlay.y);
      const x1 = Math.round(overlay.x + (overlay.points[2] ?? 0));
      const y1 = Math.round(overlay.y + (overlay.points[3] ?? 0));
      const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
      const thickness = Math.max(1, Math.round(overlay.strokeWidth));
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const ux = dx / len;
      const uy = dy / len;

      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const x = Math.round(x0 + (x1 - x0) * t);
        const y = Math.round(y0 + (y1 - y0) * t);
        filters.push(`drawbox=x=${x}:y=${y}:w=${thickness}:h=${thickness}:color=cyan:t=fill:${enableExpr(localStart, Math.min(localEnd, duration))}`);
      }

      const headLen = Math.max(8, thickness * 4);
      const angle = Math.PI / 6; // 30deg
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const rx1 = ux * cos - uy * sin;
      const ry1 = ux * sin + uy * cos;
      const rx2 = ux * cos + uy * sin;
      const ry2 = -ux * sin + uy * cos;
      const hx1 = Math.round(x1 - rx1 * headLen);
      const hy1 = Math.round(y1 - ry1 * headLen);
      const hx2 = Math.round(x1 - rx2 * headLen);
      const hy2 = Math.round(y1 - ry2 * headLen);

      const drawSegment = (sx: number, sy: number, ex: number, ey: number) => {
        const n = Math.max(Math.abs(ex - sx), Math.abs(ey - sy), 1);
        for (let i = 0; i <= n; i++) {
          const t = i / n;
          const x = Math.round(sx + (ex - sx) * t);
          const y = Math.round(sy + (ey - sy) * t);
          filters.push(`drawbox=x=${x}:y=${y}:w=${thickness}:h=${thickness}:color=cyan:t=fill:${enableExpr(localStart, Math.min(localEnd, duration))}`);
        }
      };
      drawSegment(x1, y1, hx1, hy1);
      drawSegment(x1, y1, hx2, hy2);
    }
  }

  const filterScriptPath = path.join(tmpdir(), `videoeditor-filter-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`);
  writeFileSync(filterScriptPath, filters.join(","), "utf8");
  const args = ["-y", "-i", input, "-ss", inPoint.toFixed(3), "-t", duration.toFixed(3), "-filter_script:v", filterScriptPath, output];

  return new Promise<{ ok: true }>((resolve, reject) => {
    const proc = spawn("ffmpeg", args, {
      windowsHide: true,
    });

    let stderr = "";
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    proc.on("error", (err) => {
      reject(new Error(`FFmpeg起動失敗: ${err.message}`));
    });

    proc.on("close", (code) => {
      try {
        unlinkSync(filterScriptPath);
      } catch {
        // noop
      }
      if (code === 0) {
        resolve({ ok: true });
      } else {
        reject(new Error(`FFmpeg失敗 (code=${code})\n${stderr}`));
      }
    });
  });
});
