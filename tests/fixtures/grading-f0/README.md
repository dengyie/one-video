# F0 调色证据底片

使用正式 `onevideo video-handoff`（V4）导出同一固定 24 fps、无旁白的机械测试切版；不另写渲染路径。取横幅和竖幅的同一组中帧：6（灰阶、饱和色、近肤色）、18（NASA 档案照）、30（合成景深素材及遮罩）。这是后续调色变量的关态基准，不替代真实混剪或人工验收。

```sh
repo="$PWD"  # 仓库根目录；已安装 template 依赖、FFmpeg 和 Chromium
project="$(mktemp -d "$HOME/one-video-grading-f0.XXXXXX")"
fixture="$repo/tests/fixtures/grading-f0/generate.mjs"
node "$fixture" prepare "$project"
(cd "$project" && node "$repo/cli/onevideo.mjs" video-handoff)
node "$fixture" record "$project" "$project"/out/video-handoff/v1-*/manifest.json
```

保留 V4 包和生成的 `grading-f0-<V4 manifest SHA-256>.json`。后者核验冻结输入及 V4 文件的哈希，逐幅记录版本、渲染器、实际 PNG 帧号、输出像素 ROI 和关态 RGB。后续对照固定该 V4 manifest 哈希，不为每个变量重编底片；在项目副本上应用 `cases` 中的声明（`chart` 合并到同 ID 素材，`render` 合并到项目配置）。若目录中有多个 V4 包，请显式传入选定的 manifest，而不是使用通配符。

提交的 [manifest.json](manifest.json) 固定源文件的 SHA-256、源图 ROI、遮罩码值及色卡的参考值。恒等表使用标准 RGB 单位域；陡表各通道在 0.5 以下为 0，以上斜率为 2；`p3SteepCpu` 按 G6 CPU 顺序（P3 转 sRGB 并量化，再应用陡表）记录，作为 WebGL2 比较的参考，不是 GPU 签验。色卡采样避开媒体底部渐变，档案照及景深 ROI 的渲染参考值由原始 V4 PNG 实测。遮罩由 V0 编号帧生成器生成，白为前景、黑为背景；调色参考不变换遮罩本身。

档案图为 NASA [AS11-40-5877 阿波罗 11 号月面脚印](https://images.nasa.gov/details/as11-40-5877)，Public domain。仓库中的 JPEG 是 NASA 分发的 [640×640 缩略图原始字节](https://images-assets.nasa.gov/image/as11-40-5877/as11-40-5877~small.jpg)，未重新编码；生成及测试不请求 NASA。
