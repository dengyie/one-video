# 字幕管线 · 已有能力与后续验收

## 现状与目标

[字幕模块设计](../captions.md)保留细节：内嵌整行、卡拉 OK、动感与词卡，作者强调和逐 cue 样式，双语、外部 SRT/VTT、可选 ASS、可选实测词时均有实现。接下来以 B2/E3 的真实旁白、双幅安全区、出版物同版验证为主，不重写。目标是字幕可读、跟声、原文与译文可追溯，导出不卡在浏览器特有样式上。

## 模块边界

`cli/lib/captions/{lines,compile,layout,bilingual,import,pages,subtitles,ass}.mjs` 管分行、标准 cue、避让、导出；领域只引 `vision/core` 及纯 shared。`voice` 可用字幕切行并交场景声轨测时/词锚，字幕不能反向引 `voice`；`timeline` 注入测时、画幅和布局数据。[`engine/Captions.tsx`](../../template/src/engine/Captions.tsx) 只读时间线；避让标记和测量通过契约传递，不引 Visuals/Audio。预览/发布从各自的对口阶段读取同版产物，不改变音轨或导出标准时码。

## Schema 与兼容合同

- 项目 `captions` 控制样式、外部轨与双语；分镜按场/行/cue 覆盖、以 `captionTranslations` 按画幅绑定原文。译行须匹配标准行原文和场内行号；译轨同源行时码，不插值出新旁白。默认不加译轨；ASS 需 `publish.exportAss: true`。
- `timeline.version: 1` 的 `captions.items[].{scene,text,start,end}` 是标准全片秒，`words/pages` 用全片毫秒。外部轨 `captions.source` 记录来源/偏移和哈希，`externalCue` 可追溯；无 cue 不回填，跨场/坏时码报错。词时间与标准行、WAV 指纹绑定，实测／估算／未覆盖要区分；未开启 G4 不跑 ASR，导入行只显示整行。
- 显示窗口可提前、延长、分页，但不能改 SRT/VTT 的标准行区间。保留现有 v1 与旧内嵌默认；不增加字段。未启用导入、双语、ASS、G4 的老项目不增加轨、请求或副文件；旧行无词时间沿用既有估算/视觉回退。

## 分阶段 TODO 与验收

- [x] **S0 · 冻结 B2 输入。** [固定 PCM 夹具、清单与复现](../../tests/fixtures/captions-s0/)覆盖混排专名、数字、标点、长短句和停顿，记录词首/词尾、场切前后、显式分行和字幕底板关键帧。[机械测试](../../tests/captions-s0.test.mjs)先核对横竖行表，再复用同一 WAV 和测试词时，不重合成；合成输入不代替人工门。
- [x] **S1 · 测时/导出交叉。** [双幅机械测试](../../tests/captions-s1.test.mjs)复用 S0，核对估算、实测输入、部分对齐及回退，验证外部轨偏移和错版拒绝；对照标准行、SRT/VTT 与 ASS 厘秒舍入，并分别验证 G1 原文、短译与全译。机器译文不标记为人工核对。
- [x] **S2 · 横竖实帧。** [S2 测试](../../tests/captions-s2.test.mjs)核对双幅安全带、双语渐变、词卡分页、遮挡及合成样本的词首误差和未覆盖区间；U6b 的 `publish.json` 将所审成片、时间线与已导出的 SRT/VTT/ASS 哈希归在同一版记录。P0 真实音轨不在仓库内，实测及人工看听留在下列未勾选门。
- **机械门：** `node --test tests/{architecture,caption-pages,caption-import,bilingual-captions,ass-captions,word-timing,timeline,captions-s0,captions-s1,captions-s2,render-regression}.test.mjs`，对不变轨比较标准文件字节。另运行 `ONEVIDEO_RENDER_REGRESSION=1 node --test tests/{captions-s2,render-regression}.test.mjs`：S2 双幅实渲各自跑固定帧、`onevideo preview` 对比度与 `qc`。可用 `ONEVIDEO_CAPTIONS_S2_EVIDENCE` 指定目录保留报告（含探针未覆盖项），不能用截图代替时序检查。
- [ ] **人工门：** 恢复 P0 冻结媒体并设置 `ONEVIDEO_P0_ROOT` 后，在真实音轨报告词首误差及样本未覆盖区间。mango 同时看和听冻结实片，核数字、读音、高亮、停顿、译意、底板与手机安全区，抽查外部/软轨播放器。记录时间点及是否真的覆盖两幅。词级 ASR 是测量来源，不是人工听审。

**非目标：** 自动翻译、自动纠稿、重合成配音、把软字幕的 ASS 当浏览器版式逐像素复刻。
