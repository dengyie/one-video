# U6b｜冻结 P0 双画幅机械证据

实测基线 `7871793ccf579147ac9a6794501b6366c04974fc`（U6a、U5 已合并），依赖 [A1 冻结输入](phase-a-baseline/README.md)。本记录只涉及冻结副本；mango 负责 preview 签核、成片审听和权利复核。没有运行新题生产，也没有把任何成片标为人审通过或可发布。

## 环境与输入

- Ubuntu 22.04.5 LTS x86_64；Node 24.22.3 / npm 10.8.3；Remotion 4.0.541 / Chromium 158.0.8127.2；系统 FFmpeg 4.4.2。Noto Sans CJK SC 与 A1 同包，Sans TTC SHA-256 为 `b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a`；保留了 A1 的 Devin 浏览器字体规则。
- [冻结清单](phase-a-baseline/frozen-inputs.json)的 41 项逐项符合字节数及 SHA-256。解包后 780 张源 JPEG 的序列摘要为 `c7623918cbbc68641fcc9bd7b8a9a761c3a049e857715f4a751ce42d440cbe72`。冻结 timings 和旁白及缓存 WAV 复核仍一致，竖幅五段 WAV 与横幅逐字节相同；未调用 TTS。
- `approve proposal`、`approve script`、`approve storyboard` 仅在冻结副本中执行。`validate --need-timings`：`0 error(s), 3 warning(s)`，分别是靴印段旁白语速、34.1 秒起约 5.6 秒没有新画面要素、素材密度。

## 预览、成片与 QC

- `onevideo preview` 通过：1 张 4×3 联系表（每场 2 格），对比度报告通过，22/22 覆盖项为 sampled，0 失败。最差场景文字 4.41:1（门槛 3:1），最差字幕 15.02:1。签核前常规 `onevideo render` 正确阻断：`the preview is waiting for the user`。mango 确认联系表后，在冻结副本执行 `onevideo approve preview`（`approved preview (96f1b00c73d0cd98)`）；这不是成片 review 签核。
- `onevideo render --aspect 9:16` 正常路径完成全片，无 `--force`。`onevideo qc --aspect 9:16`：`verdict: PASS`，5 张 QC 帧，报告绑定变体及主片 timeline。D3：`node template/render-regression.mjs --p0-portrait "$P0" --artifacts "$P0/out/u6b-portrait"`，发射 366、靴印 658、数据 1130 三帧均为 Infinity dB（门槛 38 dB）。
- 签核 preview 后，`onevideo render --concurrency 3` 完整重渲染 16:9（无 `--force`）。冻结原件保留为 `v1`，新片为 `out/versions/v2.mp4`（主片路径 `out/p0-documentary.mp4`），与冻结 MP4 逐字节比较不同；timeline 和冻结旁白输入未变。`onevideo qc`：`verdict: PASS`，5 张 QC 帧，报告绑定实际 `v2` 与 timeline。

| 画幅 | 文件大小 / 规格 | 响度 / 真峰 | QC 抽样 |
| --- | --- | --- | --- |
| 16:9 本轮成片 | 15,301,787 B；1920×1080 | −16.0 LUFS / −4.0 dBTP | 无黑段、冻结或旁白静音；近静止样本 38% |
| 9:16 本轮成片 | 15,500,886 B；1080×1920 | −16.0 LUFS / −4.0 dBTP | 无黑段、冻结或旁白静音；近静止样本 35% |

两版均为 H.264 / AAC 48 kHz 双声道、30 fps、1191 帧、39.70 秒。两版的 master、voice、music、sfx WAV 均为 48 kHz 双声道 PCM float、39.70 秒；重渲染横版的四份 WAV 都与冻结横版的对应 WAV 哈希一致。整体听感、声音遮掩、实际字幕同步和手机全屏构图仍需人审。

| 证据 | SHA-256 |
| --- | --- |
| 16:9 MP4（冻结原件） | `d95b589f305c533a244d4002cb708c3f3b3adbd24afe29588ad8268e6aeae3c4` |
| 16:9 MP4（本轮 v2） | `0002ccc524b87b05e4433b41821e806cd739e6f5c14ae837b9ebd64fced23fb9` |
| 9:16 MP4 | `f77a46aef557c78e554e4e4975d6f0242ad57b9441c6ae73a3e881c46ed65f9b` |
| 16:9 timeline | `e7ab1909d68b25c13797ee215472e6da5f38a572705661c2e000ed639fbd2def` |
| 9:16 timeline | `cc9edce92fb37f65ec7b4770055e4b34c27962e57770a7fec98dcbcf4ba9190c` |
| Preview manifest / 联系表 | `477731ab18e459ed3693056d517c1bf6975aa7f9186452e286a1826e32b24b7b` / `1cf84db36870375a631097cdb3ab30f384f7e526300bcfbb435d33ba6dd4800f` |
| Preview 对比度 | `d229bba55c78b23901951a70af46fce7112845d19d47c5181d50c16fa0e9cbcd` |
| 16:9 QC / 9:16 QC | `6361ceed9de04aa6c14f9e4840885fa6e18754368263a4136892bd70421e8635` / `461e2ae8500805b5dcb708b683fc1dc3408dd75eb562d9204a778115fd81798d` |
| 16:9 交付分轨 manifest / 母带 | `c935d0a8ec18ab8578722f73f4482f1e26db78cece342e395541472f3ec5608e` / `1de3fa5244c7b34315739b870f478e5e7476d4fef2cca6f829581adcff4ab6dc` |
| 9:16 交付分轨 manifest / 母带 | `be1c61433b17e119f2fa7576a670d4a1ccbbafcf0110bac4f84fb0d3e83a2e2e` / `3c71ac227f0511ead9c23c4c768e6c77bcfef745cae357c936775904e2c2496e` |
| 16:9 SRT / VTT（未发布） | `dbaa13e553e18bc4ef1c3c0fc11c86c99cd595230d26044b27653dc64cd2482b` / `b66822f1c06f774d7c0990a95bb454ca4a415f332bb178c80dacf334793e0587` |
| 9:16 SRT / VTT（未发布） | `6389e83a65b02f124542da0b5f39454a3204b81d80a79ec94e5894b7c4101d4a` / `283b550721a6538a2f5b1a5be4462a2a94aad7c6a9c80d35b0f2a5a36805a98b` |

## 隔离门禁与未覆盖项

- 隔离副本 `publish --no-web --no-archive` 拒绝冻结原件的旧报告（`review stage is stale`，报告未绑定已验证版本），也拒绝已过 QC 但未签核 review 的横版 v2（`review stage is awaiting-approval`）。两次均未生成发布目录或发布清单。
- 在隔离副本用实际竖版及其 QC 检查独立状态：移走 QC 得到 `pending`，还原未签 QC 得到 `awaiting-approval`，逐一替换一字节的 MP4、替换 caption timeline 文本均得到 `stale`；恢复文件后回到 `awaiting-approval`。没有执行 `approve review`。
- 仅用未发布的文本构建器复核两版各 14 条有效范围内的 SRT/VTT 字幕、NASA 来源及描述。只核查本地归档文件选择；没有上传或触发外部归档，也没有生成实际发布包。待人审、许可与正式版本齐备后，才能验实包清单及归档。
- `node --test tests/{publish,publish-web,state,archive,renders,architecture}.test.mjs`：61 通过、0 失败、0 跳过。既有隔离夹具覆盖通过签核后的出包、篡改拒绝及归档读回；夹具结果不等于 P0 发布批准。
