// scripts/wasm/*.wat → src の .ts（base64 で埋め込む）。wabt は依存に入れていない:
//   npm i --no-save wabt && node scripts/wasm/build.mjs
import { readFileSync, writeFileSync } from "node:fs";
import wabtInit from "wabt";

const wabt = await wabtInit();
for (const [name, to, konst, what] of [
  ["thresh", "src/aruco/threshWasm.ts", "THRESH_WASM", "明るさと二値化"],
  ["yuv", "src/vision/yuvWasm.ts", "YUV_WASM", "録画の YUV → RGBA"],
]) {
  const src = readFileSync(new URL(`./${name}.wat`, import.meta.url)); // バイト列のまま渡す（文字列で渡すと日本語のコメントを読めない）
  const mod = wabt.parseWat(`${name}.wat`, src, { simd: true, bulk_memory: true });
  mod.validate();
  const { buffer } = mod.toBinary({});
  const b64 = Buffer.from(buffer).toString("base64");
  writeFileSync(
    new URL(`../../${to}`, import.meta.url),
    `// scripts/wasm/build.mjs が作る（手で直さない）。元は scripts/wasm/${name}.wat（${what}。WASM SIMD）
export const ${konst} = "${b64}";
`,
  );
  console.log(`${name}.wasm ${buffer.length} bytes`);
}
