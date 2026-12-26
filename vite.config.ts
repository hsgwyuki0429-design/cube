import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import preact from "@preact/preset-vite";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

const root = dirname(fileURLToPath(import.meta.url));

// アプリの版（src/app/version.ts）: 番号は iOS のワークフローが CV_BUILD で渡す
function buildInfo() {
  let sha = process.env.CV_SHA || process.env.GITHUB_SHA || "";
  if (!sha) {
    try {
      sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      // git がない所でも作れるように
    }
  }
  return { number: Number(process.env.CV_BUILD) || null, sha: sha.slice(0, 7), date: new Date().toISOString() };
}

export default defineConfig(({ mode }) => ({
  base: "./",
  define: { __BUILD__: JSON.stringify(buildInfo()) },
  plugins: [
    preact(),
    ...(mode === "lan" ? [basicSsl()] : []),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg", "icon-192.png", "icon-512.png"],
      manifest: {
        name: "CubeVision — カメラでキューブ追跡",
        short_name: "CubeVision",
        description: "カメラ1つで、手持ちのルービックキューブの回転を追跡して画面に再現します。",
        lang: "ja",
        theme_color: "#10131a",
        background_color: "#10131a",
        display: "standalone",
        orientation: "any",
        start_url: "./",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,woff2,wav}"],
        // いちばん大きいのは OpenCV.js の SIMD 版（約 4MB）。ArUco の画面の解析 Worker も同じファイルを読む
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        // 枠なしのシールの読み（約 3.5MB）: 選んだ人だけが読み込み、次からは端末に残した分を使う（URL に版が付いている）
        runtimeCaching: [{ urlPattern: /\/cube-read\.wasm/, handler: "CacheFirst", options: { cacheName: "cube-read", expiration: { maxEntries: 2 } } }],
      },
    }),
  ],
  worker: { format: "es" },
  // cubing.js のソルバーは自前の Worker で動く。プリロード補助コードがメインのチャンクから
  // 読み込まれると Worker 内で document を参照して落ちるので、注入しない
  // aruco.html は本体の ArUco の画面へ移動するだけのページ（以前の検証ページの URL を残す）
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 16000,
    modulePreload: false,
    rollupOptions: { input: { main: resolve(root, "index.html"), aruco: resolve(root, "aruco.html") } },
  },
  optimizeDeps: { exclude: ["cubing"] },
  server: { host: mode === "lan" ? true : undefined },
}));
