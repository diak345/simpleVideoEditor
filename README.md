# Video Crop Editor (Electron + React)

## 概要
Windows向けのシンプルな動画クロップアプリです。動画の任意領域を指定してFFmpegで書き出します。

## 実装範囲
- 動画読み込み（mp4/mov/avi）
- 動画プレビュー（HTML5 video）
- クロップ矩形の作成済みUI（移動/四隅リサイズ）
- UI座標 -> 実動画座標への変換
- FFmpegでクロップ書き出し
- 追加要件の土台: テキスト/図形オーバーレイ表示、timelineプレースホルダー

## 前提
- `ffmpeg` が PATH 上で実行可能
- Node.js 18+

## 起動
```bash
npm install
npm run dev
```

## ビルド
```bash
npm run build
```

## 操作
1. `ファイル選択`
2. クロップ枠をドラッグ/リサイズ
3. `書き出し` で保存先を選択

## 補足
- 現在の書き出し対象はクロップのみです（テキスト/図形はプレビュー表示のみ）。
- timelineはMVPとして動画ネイティブコントロールのシークを利用しています。