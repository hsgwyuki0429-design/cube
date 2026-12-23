;; 録画の 1 フレーム（YUV 4:2:0・BT.709・全範囲）→ RGBA（src/vision/framePixels.ts の yuvFast と全く同じ画素。tests/framePixels.test.ts で照合）。
;; R = Y + round(1.5748 V)・B = Y + round(1.8556 U)・G = Y + round(-0.187 U - 0.468 V) を 2^22 倍の整数で計算し、0〜255 に切る
;; （全部の U・V で JS の丸めと同じになることを確かめた倍率。変えるときは確かめ直す）。横 16 画素 × 縦 2 行ずつ（SIMD）。
;; 幅が 16 の倍数でなければ右の端は最後の 16 画素を重ねて書く（幅は偶数・16 以上）。
;;   node scripts/wasm/build.mjs で src/vision/yuvWasm.ts を作り直す
(module
  (memory (export "mem") 1)
  ;; y・u・v: 面の先頭。ys・us・vs: 1 行のバイト数。nv12: 1 なら u が U と V の交互（v・vs は使わない）
  (func (export "yuv")
    (param $y i32) (param $ys i32) (param $u i32) (param $us i32) (param $v i32) (param $vs i32) (param $nv12 i32)
    (param $w i32) (param $h i32) (param $out i32)
    (local $row i32) (local $x i32) (local $cx i32) (local $line i32) (local $p i32) (local $o i32) (local $last i32)
    (local $t v128) (local $U v128) (local $V v128) (local $Ul v128) (local $Uh v128) (local $Vl v128) (local $Vh v128)
    (local $r v128) (local $g v128) (local $b v128) (local $r0 v128) (local $r1 v128) (local $g0 v128) (local $g1 v128) (local $b0 v128) (local $b1 v128)
    (local $lo v128) (local $hi v128) (local $R8 v128) (local $G8 v128) (local $B8 v128) (local $rg0 v128) (local $rg1 v128) (local $ba0 v128) (local $ba1 v128)
    (local.set $last (i32.sub (local.get $w) (i32.const 16)))
    (block $done
      (loop $rows
        (br_if $done (i32.ge_s (local.get $row) (local.get $h)))
        (local.set $x (i32.const 0))
        (loop $cols
          (local.set $cx (i32.shr_u (local.get $x) (i32.const 1)))
          ;; 8 個の U・V（128 を引いた 16 ビット）
          (if (local.get $nv12)
            (then
              (local.set $t (v128.load align=1 (i32.add (local.get $u) (local.get $x))))
              (local.set $U (v128.and (local.get $t) (i16x8.splat (i32.const 255))))
              (local.set $V (i16x8.shr_u (local.get $t) (i32.const 8))))
            (else
              (local.set $U (v128.load8x8_u align=1 (i32.add (local.get $u) (local.get $cx))))
              (local.set $V (v128.load8x8_u align=1 (i32.add (local.get $v) (local.get $cx))))))
          (local.set $U (i16x8.sub (local.get $U) (i16x8.splat (i32.const 128))))
          (local.set $V (i16x8.sub (local.get $V) (i16x8.splat (i32.const 128))))
          (local.set $Ul (i32x4.extend_low_i16x8_s (local.get $U)))
          (local.set $Uh (i32x4.extend_high_i16x8_s (local.get $U)))
          (local.set $Vl (i32x4.extend_low_i16x8_s (local.get $V)))
          (local.set $Vh (i32x4.extend_high_i16x8_s (local.get $V)))
          (local.set $r (i16x8.narrow_i32x4_s
            (i32x4.shr_s (i32x4.add (i32x4.mul (local.get $Vl) (i32x4.splat (i32.const 6605190))) (i32x4.splat (i32.const 2097152))) (i32.const 22))
            (i32x4.shr_s (i32x4.add (i32x4.mul (local.get $Vh) (i32x4.splat (i32.const 6605190))) (i32x4.splat (i32.const 2097152))) (i32.const 22))))
          (local.set $b (i16x8.narrow_i32x4_s
            (i32x4.shr_s (i32x4.add (i32x4.mul (local.get $Ul) (i32x4.splat (i32.const 7782951))) (i32x4.splat (i32.const 2097152))) (i32.const 22))
            (i32x4.shr_s (i32x4.add (i32x4.mul (local.get $Uh) (i32x4.splat (i32.const 7782951))) (i32x4.splat (i32.const 2097152))) (i32.const 22))))
          (local.set $g (i16x8.narrow_i32x4_s
            (i32x4.shr_s (i32x4.sub (i32x4.sub (i32x4.splat (i32.const 2097152)) (i32x4.mul (local.get $Ul) (i32x4.splat (i32.const 785695)))) (i32x4.mul (local.get $Vl) (i32x4.splat (i32.const 1963456)))) (i32.const 22))
            (i32x4.shr_s (i32x4.sub (i32x4.sub (i32x4.splat (i32.const 2097152)) (i32x4.mul (local.get $Uh) (i32x4.splat (i32.const 785695)))) (i32x4.mul (local.get $Vh) (i32x4.splat (i32.const 1963456)))) (i32.const 22))))
          ;; 色の足し分は横 2 画素で同じ
          (local.set $r0 (i8x16.shuffle 0 1 0 1 2 3 2 3 4 5 4 5 6 7 6 7 (local.get $r) (local.get $r)))
          (local.set $r1 (i8x16.shuffle 8 9 8 9 10 11 10 11 12 13 12 13 14 15 14 15 (local.get $r) (local.get $r)))
          (local.set $g0 (i8x16.shuffle 0 1 0 1 2 3 2 3 4 5 4 5 6 7 6 7 (local.get $g) (local.get $g)))
          (local.set $g1 (i8x16.shuffle 8 9 8 9 10 11 10 11 12 13 12 13 14 15 14 15 (local.get $g) (local.get $g)))
          (local.set $b0 (i8x16.shuffle 0 1 0 1 2 3 2 3 4 5 4 5 6 7 6 7 (local.get $b) (local.get $b)))
          (local.set $b1 (i8x16.shuffle 8 9 8 9 10 11 10 11 12 13 12 13 14 15 14 15 (local.get $b) (local.get $b)))
          ;; 縦 2 行（高さが奇数なら最後は 1 行）
          (local.set $line (i32.const 0))
          (loop $two
            (local.set $p (i32.add (i32.add (local.get $y) (i32.mul (i32.add (local.get $row) (local.get $line)) (local.get $ys))) (local.get $x)))
            (local.set $o (i32.add (local.get $out) (i32.shl (i32.add (i32.mul (i32.add (local.get $row) (local.get $line)) (local.get $w)) (local.get $x)) (i32.const 2))))
            (local.set $lo (v128.load8x8_u align=1 (local.get $p)))
            (local.set $hi (v128.load8x8_u offset=8 align=1 (local.get $p)))
            (local.set $R8 (i8x16.narrow_i16x8_u (i16x8.add (local.get $lo) (local.get $r0)) (i16x8.add (local.get $hi) (local.get $r1))))
            (local.set $G8 (i8x16.narrow_i16x8_u (i16x8.add (local.get $lo) (local.get $g0)) (i16x8.add (local.get $hi) (local.get $g1))))
            (local.set $B8 (i8x16.narrow_i16x8_u (i16x8.add (local.get $lo) (local.get $b0)) (i16x8.add (local.get $hi) (local.get $b1))))
            (local.set $t (i8x16.splat (i32.const 255)))
            (local.set $rg0 (i8x16.shuffle 0 16 1 17 2 18 3 19 4 20 5 21 6 22 7 23 (local.get $R8) (local.get $G8)))
            (local.set $rg1 (i8x16.shuffle 8 24 9 25 10 26 11 27 12 28 13 29 14 30 15 31 (local.get $R8) (local.get $G8)))
            (local.set $ba0 (i8x16.shuffle 0 16 1 17 2 18 3 19 4 20 5 21 6 22 7 23 (local.get $B8) (local.get $t)))
            (local.set $ba1 (i8x16.shuffle 8 24 9 25 10 26 11 27 12 28 13 29 14 30 15 31 (local.get $B8) (local.get $t)))
            (v128.store align=1 (local.get $o) (i8x16.shuffle 0 1 16 17 2 3 18 19 4 5 20 21 6 7 22 23 (local.get $rg0) (local.get $ba0)))
            (v128.store offset=16 align=1 (local.get $o) (i8x16.shuffle 8 9 24 25 10 11 26 27 12 13 28 29 14 15 30 31 (local.get $rg0) (local.get $ba0)))
            (v128.store offset=32 align=1 (local.get $o) (i8x16.shuffle 0 1 16 17 2 3 18 19 4 5 20 21 6 7 22 23 (local.get $rg1) (local.get $ba1)))
            (v128.store offset=48 align=1 (local.get $o) (i8x16.shuffle 8 9 24 25 10 11 26 27 12 13 28 29 14 15 30 31 (local.get $rg1) (local.get $ba1)))
            (local.set $line (i32.add (local.get $line) (i32.const 1)))
            (br_if $two (i32.and (i32.lt_s (local.get $line) (i32.const 2)) (i32.lt_s (i32.add (local.get $row) (local.get $line)) (local.get $h)))))
          ;; 次の 16 画素（右の端は重ねる）
          (if (i32.lt_s (local.get $x) (local.get $last))
            (then
              (local.set $x (i32.add (local.get $x) (i32.const 16)))
              (if (i32.gt_s (local.get $x) (local.get $last)) (then (local.set $x (local.get $last))))
              (br $cols))))
        (local.set $u (i32.add (local.get $u) (local.get $us)))
        (local.set $v (i32.add (local.get $v) (local.get $vs)))
        (local.set $row (i32.add (local.get $row) (i32.const 2)))
        (br $rows)))))
