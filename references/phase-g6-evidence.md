# Phase G6｜色彩空间合同与 WebGL/GLSL 后端证据

验证基于 `origin/main` `f4a2177`，环境为 A2 固定渲染环境（Remotion 4.0.541 自带 Chrome Headless Shell、Node v24.22.3、linux-x64，4 vCPU，**无物理 GPU**）。合同与后端规则见[调色设计 · G6](color-grading-design.md#g6色彩空间合同与-webglglsl-执行后端)。

## 自动化验证

| 套件 | 覆盖内容 | 结果 |
| --- | --- | --- |
| [`tests/colorspace.test.mjs`](../tests/colorspace.test.mjs) | Display P3 / Rec.2020 → sRGB 矩阵与公开值一致，`srgb`/`rec709` 无矩阵；已知输入的固定 8-bit 输出（如 P3 `[200,60,32] → [217,42,3]`、Rec.2020 `[200,60,32] → [247,0,4]`），超色域逐通道裁剪，alpha 不变；CPU 路径重复执行逐字节一致，输入空间先于 LUT；WebGL 纹理尺寸超限给出回退原因；schema 接受四个 SDR 空间与 `cpu`/`webgl`，拒绝 `pq`/`hlg`/`aces`/`slog3`；旧项目时间线与未改前完全相同，仅显式 `webgl` 写入时间线 | PASS（6/6） |
| [`tests/render-regression.test.mjs`](../tests/render-regression.test.mjs) `input color space …` | 320×180 色卡：关闭/`srgb`/无调色但选 WebGL 三者 PNG 逐字节一致；`display-p3` 在 CPU、WebGL2（SwiftShader ANGLE）、无 WebGL2（`--gl=swiftshader`）三条路径的四个色块样点均为 `[10,91,165] [217,42,3] [0,183,64] [184,184,184]`；WebGL 重复渲染逐字节一致，WebGL 与 CPU 整帧最大差 0；无 WebGL2 时日志一次 `WebGL2 → CPU (no WebGL2 context)`，结果与同环境 CPU 逐字节一致；P3+LUT、视频解码、JPEG 帧序列三种素材 WebGL 与 CPU 一致；声明了 `rec2020` 的水印 logo（整帧 UI）像素不变 | PASS |
| `render-regression.test.mjs` 其余 G5/P3-A 用例 | 3D LUT 仅作用于选用素材、匹配剪辑同级调色 | PASS |
| [`tests/architecture.test.mjs`](../tests/architecture.test.mjs) | 共享叶模块与组合根约束 | PASS |
| `npm test` / `npm run typecheck` | 全量 774 项（768 通过、6 跳过） / TypeScript | PASS |

**旧项目像素不变。** `Postman keyframes` 三张 PNG 在本分支与 `origin/main` 同环境产物 SHA-256 完全相同（`hook` `af26a178…`、`portrait` `4bc60203…`、`snow` `2ffb6c8f…`）。该用例与仓库基线 PNG 的 PSNR 不达 38 dB 在 `origin/main` 上同样失败，是本机 Chrome 环境与基线生成环境的既有漂移，与 G6 无关。

## 性能与平台

[`template/color-bench.mjs`](../template/color-bench.mjs)：60 帧互不相同的 1920×1080 JPEG 帧序列，`footage` 场景，`renderMedia` h264、`concurrency: 1`，33³ LUT。

| 情形 | GL | ms/帧 | 60 帧总计 |
| --- | --- | ---: | ---: |
| 关闭（旧项目） | swangle | 138 | 8.3 s |
| LUT · CPU | swangle | 232 | 13.9 s |
| LUT · WebGL2 | swangle | 195 | 11.7 s |
| Rec.2020 + LUT · CPU | swangle | 323 | 19.4 s |
| Rec.2020 + LUT · WebGL2 | swangle | 190 | 11.4 s |
| Rec.2020 + LUT · 选 WebGL、无 WebGL2（回退 CPU） | swiftshader | 328 | 19.7 s |

结论：

- 色彩处理的增量开销：CPU 约 94–185 ms/帧，WebGL2 约 52–57 ms/帧；即便是无 GPU 的 SwiftShader 软件 WebGL2，叠加输入空间转换时也比 CPU 快约 41%，且与 CPU 输出一致。
- 回退路径耗时与 CPU 相当，日志明确，不跳过转换。
- 平台差异：本机只测了 SwiftShader（ANGLE，`MAX_3D_TEXTURE_SIZE` 2048）；Chromium 传统 SwiftShader GL 无 WebGL2，走回退。硬件 GPU/驱动只承诺每个取整点与 CPU 差 ≤1 码值（陡峭 LUT 会放大），未在真实 GPU 上测量。
- 因此默认仍为 CPU（参考实现），`render.colorBackend: "webgl"` 为显式选用；在目标渲染机测得一致后再考虑改默认。
