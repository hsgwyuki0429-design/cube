;; 専用のマーカー検出（src/aruco/quadDetect.ts）の二値化。明るさ v（1 画素 1 バイト、行の幅 vs: w より 8 以上広く、余りは 0）を、
;; まわり win × win の平均より c 以上暗い画素を 1 にしたビット列（行の幅 stride バイト、画素 x は x >> 3 バイト目の x & 7 ビット）にする。
;; 窓の中の和は、列ごとの縦の和（16 ビット。行が進むたびに 1 行足して 1 行引く）を横に win 個足して作る。横は、先に 4 個ずつの和
;; （sum4）を作り、窓 = 1 個か 3 個 + 4 個の和 × 0〜3 で足す（11 なら 3 + 4 + 4）。8 画素ずつ（SIMD）。
;; 上下の half 行・左の 8 列は 0（暗くない）のまま。右の端は窓が画像の外（0）にかかるので暗くなりにくい。
;; win は 15 まで（(255 + c) × win² と窓の和が 16 ビットに収まること）。
;;   node scripts/wasm/build.mjs で src/aruco/threshWasm.ts を作り直す
(module
  (memory (export "mem") 48)
  ;; 1 行分の RGBA（n 画素）→ 明るさ max(R, G, B)。16 画素ずつ（余りは書きすぎる: 呼ぶ側が後から 0 にする）
  (func (export "luma") (param $src i32) (param $v i32) (param $n i32)
    (local $end i32) (local $a v128) (local $b v128) (local $c v128) (local $d v128) (local $low v128)
    (local.set $low (i32x4.splat (i32.const 255)))
    (local.set $end (i32.add (local.get $v) (local.get $n)))
    (block $done
      (loop $px
        (br_if $done (i32.ge_u (local.get $v) (local.get $end)))
        (local.set $a (v128.load align=1 (local.get $src)))
        (local.set $b (v128.load offset=16 align=1 (local.get $src)))
        (local.set $c (v128.load offset=32 align=1 (local.get $src)))
        (local.set $d (v128.load offset=48 align=1 (local.get $src)))
        (local.set $a (v128.and (local.get $low) (i8x16.max_u (local.get $a) (i8x16.max_u (i32x4.shr_u (local.get $a) (i32.const 8)) (i32x4.shr_u (local.get $a) (i32.const 16))))))
        (local.set $b (v128.and (local.get $low) (i8x16.max_u (local.get $b) (i8x16.max_u (i32x4.shr_u (local.get $b) (i32.const 8)) (i32x4.shr_u (local.get $b) (i32.const 16))))))
        (local.set $c (v128.and (local.get $low) (i8x16.max_u (local.get $c) (i8x16.max_u (i32x4.shr_u (local.get $c) (i32.const 8)) (i32x4.shr_u (local.get $c) (i32.const 16))))))
        (local.set $d (v128.and (local.get $low) (i8x16.max_u (local.get $d) (i8x16.max_u (i32x4.shr_u (local.get $d) (i32.const 8)) (i32x4.shr_u (local.get $d) (i32.const 16))))))
        (v128.store align=1 (local.get $v) (i8x16.narrow_i16x8_u (i16x8.narrow_i32x4_s (local.get $a) (local.get $b)) (i16x8.narrow_i32x4_s (local.get $c) (local.get $d))))
        (local.set $src (i32.add (local.get $src) (i32.const 64)))
        (local.set $v (i32.add (local.get $v) (i32.const 16)))
        (br $px))))
  (func (export "thresh")
    (param $v i32) (param $vs i32) (param $w i32) (param $h i32) (param $win i32) (param $c i32)
    (param $col i32) (param $mask i32) (param $stride i32) (param $sum4 i32)
    (local $half i32) (local $y i32) (local $x i32) (local $p i32) (local $q i32) (local $r i32) (local $three i32) (local $n4 i32) (local $to4 i32) (local $m i32) (local $rowV i32)
    (local $sum v128) (local $area v128) (local $cv v128)
    (local.set $half (i32.shr_u (local.get $win) (i32.const 1)))
    (local.set $area (i16x8.splat (i32.mul (local.get $win) (local.get $win))))
    (local.set $three (i32.eq (i32.and (local.get $win) (i32.const 3)) (i32.const 3)))
    (local.set $n4 (i32.shr_u (local.get $win) (i32.const 2)))
    (local.set $to4 (i32.sub (local.get $sum4) (local.get $col)))
    (local.set $cv (i16x8.splat (local.get $c)))
    ;; 列の和（w + 48 個）とビット列を 0 に
    (memory.fill (local.get $col) (i32.const 0) (i32.shl (i32.add (local.get $w) (i32.const 48)) (i32.const 1)))
    (memory.fill (local.get $mask) (i32.const 0) (i32.mul (local.get $h) (local.get $stride)))
    (if (i32.lt_s (local.get $h) (local.get $win)) (then (return)))
    ;; 最初の win - 1 行を足しておく
    (local.set $y (i32.const 0))
    (block $initDone
      (loop $init
        (br_if $initDone (i32.ge_s (local.get $y) (i32.sub (local.get $win) (i32.const 1))))
        (local.set $r (i32.add (local.get $v) (i32.mul (local.get $y) (local.get $vs))))
        (local.set $x (i32.const 0))
        (loop $ax
          (local.set $p (i32.add (local.get $col) (i32.shl (local.get $x) (i32.const 1))))
          (v128.store align=1 (local.get $p)
            (i16x8.add (v128.load align=1 (local.get $p)) (v128.load8x8_u align=1 (i32.add (local.get $r) (local.get $x)))))
          (local.set $x (i32.add (local.get $x) (i32.const 8)))
          (br_if $ax (i32.lt_s (local.get $x) (local.get $w))))
        (local.set $y (i32.add (local.get $y) (i32.const 1)))
        (br $init)))
    (local.set $y (local.get $half))
    (block $done
      (loop $rows
        (br_if $done (i32.ge_s (local.get $y) (i32.sub (local.get $h) (local.get $half))))
        ;; 行 y + half を足し、行 y - half - 1 を引く
        (local.set $r (i32.add (local.get $v) (i32.mul (i32.add (local.get $y) (local.get $half)) (local.get $vs))))
        (local.set $x (i32.const 0))
        (if (i32.gt_s (local.get $y) (local.get $half))
          (then
            (local.set $q (i32.sub (local.get $r) (i32.mul (local.get $win) (local.get $vs))))
            (loop $ax2
              (local.set $p (i32.add (local.get $col) (i32.shl (local.get $x) (i32.const 1))))
              (v128.store align=1 (local.get $p)
                (i16x8.sub
                  (i16x8.add (v128.load align=1 (local.get $p)) (v128.load8x8_u align=1 (i32.add (local.get $r) (local.get $x))))
                  (v128.load8x8_u align=1 (i32.add (local.get $q) (local.get $x)))))
              (local.set $x (i32.add (local.get $x) (i32.const 8)))
              (br_if $ax2 (i32.lt_s (local.get $x) (local.get $w)))))
          (else
            (loop $ax3
              (local.set $p (i32.add (local.get $col) (i32.shl (local.get $x) (i32.const 1))))
              (v128.store align=1 (local.get $p)
                (i16x8.add (v128.load align=1 (local.get $p)) (v128.load8x8_u align=1 (i32.add (local.get $r) (local.get $x)))))
              (local.set $x (i32.add (local.get $x) (i32.const 8)))
              (br_if $ax3 (i32.lt_s (local.get $x) (local.get $w))))))
        ;; 横 4 個ずつの和（sum4[x] = col[x] + … + col[x + 3]）。窓の右の端（w + 7 + half）まで
        (local.set $x (i32.const 0))
        (loop $s4
          (local.set $p (i32.add (local.get $col) (i32.shl (local.get $x) (i32.const 1))))
          (v128.store align=1 (i32.add (local.get $sum4) (i32.shl (local.get $x) (i32.const 1)))
            (i16x8.add
              (i16x8.add (v128.load align=1 (local.get $p)) (v128.load offset=2 align=1 (local.get $p)))
              (i16x8.add (v128.load offset=4 align=1 (local.get $p)) (v128.load offset=6 align=1 (local.get $p)))))
          (local.set $x (i32.add (local.get $x) (i32.const 8)))
          (br_if $s4 (i32.lt_s (local.get $x) (i32.add (local.get $w) (i32.const 8)))))
        ;; この行の二値化（x = 8 から 8 画素ずつ）
        (local.set $rowV (i32.add (local.get $v) (i32.mul (local.get $y) (local.get $vs))))
        (local.set $m (i32.add (local.get $mask) (i32.mul (local.get $y) (local.get $stride))))
        (local.set $x (i32.const 8))
        (block $rowDone
          (loop $tx
            (br_if $rowDone (i32.ge_s (local.get $x) (local.get $w)))
            (local.set $p (i32.add (local.get $col) (i32.shl (i32.sub (local.get $x) (local.get $half)) (i32.const 1))))
            (local.set $sum (v128.load align=1 (local.get $p)))
            (if (local.get $three)
              (then
                (local.set $sum (i16x8.add (local.get $sum) (i16x8.add (v128.load offset=2 align=1 (local.get $p)) (v128.load offset=4 align=1 (local.get $p)))))
                (local.set $p (i32.add (local.get $p) (i32.const 4)))))
            ;; p + 2 から 4 個の和を n4 回
            (local.set $p (i32.add (i32.add (local.get $p) (i32.const 2)) (local.get $to4)))
            (if (i32.gt_s (local.get $n4) (i32.const 0)) (then (local.set $sum (i16x8.add (local.get $sum) (v128.load align=1 (local.get $p))))))
            (if (i32.gt_s (local.get $n4) (i32.const 1)) (then (local.set $sum (i16x8.add (local.get $sum) (v128.load offset=8 align=1 (local.get $p))))))
            (if (i32.gt_s (local.get $n4) (i32.const 2)) (then (local.set $sum (i16x8.add (local.get $sum) (v128.load offset=16 align=1 (local.get $p))))))
            (i32.store8 (i32.add (local.get $m) (i32.shr_u (local.get $x) (i32.const 3)))
              (i16x8.bitmask
                (i16x8.lt_u
                  (i16x8.mul (i16x8.add (v128.load8x8_u align=1 (i32.add (local.get $rowV) (local.get $x))) (local.get $cv)) (local.get $area))
                  (local.get $sum))))
            (local.set $x (i32.add (local.get $x) (i32.const 8)))
            (br $tx)))
        (local.set $y (i32.add (local.get $y) (i32.const 1)))
        (br $rows)))))
