# 特效管线 · 剪辑意图、场景叠层与胶片质感

## 现状与目标

[P4-A](../p4a-intent-transitions.md) 已有显式转场优先级、意图到转场和共享进度。[`timeline/transitions.mjs`](../../cli/lib/timeline/transitions.mjs) 解析交界，[`shared/transition.mjs`](../../shared/transition.mjs) 持有进度/遮罩数学，`Visuals.tsx` 跑前景/背景/框架分层。[`Overlay.tsx`](../../template/src/components/Overlay.tsx) 渲染 Lottie、箭头、标记、聚光、闪白、大字等与 `FilmLook`；`MotionBlur.tsx` 按镜头速度作模糊，硬切不继承速度。现有 [场景配方](../scene-catalog.md#场景配方-lib-recipe)和动效规则可复用；C3/E3 的真实节奏、视觉负荷与双画幅验收未结项。

目的是用有限的效果标出定位、揭示、复核和章节变化；在适当的镜头不用效果。优先发挥已支持的效果，不扩大到与信息无关的装饰库。

## 模块边界

- `timeline/{compile,transitions,cues}.mjs` 解析作者输入，`events.mjs` 从已编译数据提取用于节奏检查的画面事件；`assets/compile.mjs`、`library/` 交付本地素材/叠层引用，不能导入 React。CLI 只使用现有白名单；确需双边共享的曲线、几何进纯 `shared/`。
- `Visuals` 在场景轨内驱动转场与 overlay；`Overlay.tsx`、`MotionBlur.tsx` 作为组件不引用 scenes 或独立轨。FilmLook 保持由 `Video.tsx` 装配，位于画面之上、字幕和水印之下；`Video` 不新增判定逻辑，不在调色节点套整帧效果。
- 片段桥接的 `crossfade` 在同一帧区间重叠双方完整画面；上一片段的 `chapterCard: true` 在下一片段首场显示画面级章节卡。两者不改场次帧数、不移旁白、不占用字幕轨。
- 只消费[视频](video.md)给定交界和镜头、[滤镜](grading.md)给定的媒体像素。SFX 仍从时间线的既有策略交给[声音](audio.md)，不可随视觉意图暗增音效。字幕避让通过数据和现有门禁，不读 `Captions.tsx`。

## Schema 与兼容合同

| 作者输入 | v1 输出 / 约束 |
|---|---|
| 分镜 `enter/exit`（字符串或对象）与后场 `transitionIntent` | 后场 enter → 前场 exit → 后场意图 → 同设备/inherit → 章节 → 主题；`transitionIn` / `transitionOut` 写类型、帧数、`lead/tail`、方向及适用的 easing/focus/intent。共享一套重叠时钟，每场重叠上限 40%；不改变 `from/durationInFrames` 或片尾原语义。 |
| `scenes[].overlays` 的类型、`at/duration`、图标/文本/锚点、可选素材 | 编成 `t/end` 场内秒，`at` 缺省为 0；没有 duration 沿用场景尾部默认。位置相对画面，`aspects` 仅覆盖当前画幅；`on/place/offset` 绑定合法场景锚点，未知作者锚点报错，渲染未量到合法锚点时以 `x/y/rect` 回退。已用 Lottie 供 `timeline.lottie`；明确 `scrim: 0` 不等于缺省。 |
| 项目 `look` 的 `grain/vignette/leak` | `timeline.look` 沿用项目值 → 主题 → null；无有效强度不加纹理。按帧确定性生成；不改变媒体 grade、探针标记或字幕色。 |

不新增 `effects` 顶层对象，不迁移 schema；下一轮首选既有字段与显式配方择用，配方不是新全局默认。若验证后必须扩充枚举/字段，另签合同：有明确用途、归属、作用层、单位和不配置时的旧行为，配套作者 schema、编译、消费者和门禁共同覆盖。未采用新配方的旧项目/旧 timeline 保留全部已有转场、cue、音轨和像素；不把新策略静默并入主题。仅采用意图不许改原有 SFX 时间线；显式转场 `sfx` 保留原合同。

## 分阶段 TODO

- [x] **X0 · 极小证据夹具（机械）。** [固定夹具与复现命令](../../tests/fixtures/effects-x0/README.md)复用 V4 双幅交付包，冻结两场和极短场、同设备/继承世界、证据细节切入和换章各一组；测交界前/首/中/末/后，记录视觉前景/背景位置与文字安全区、版本及 SHA-256；用 P0 真切点作对照。人工观看留待 X4。
- [x] **X1 · 转场深测。** 核对显式覆盖/默认、短场 40% 上限、首尾 fade、遮罩互补、dip 黑场边界、through 背景幅度弱于前景且标题保留框架。记录硬切无残余模糊、无意外露底；如命中黑段门禁，保留记录并核对实际长度，不给特效豁免。
- [x] **X2 · 信息叠层与证据配方。** 用已有 `documentary-verify-reveal` 做定位→揭示→复核。测试 cue 时间、锚点缺失回退、双语字幕或窄版上的下三分之一、来源条保留、word 对比度、Lottie 本地引用及素材许可；装饰不能算作叙事推进。不挪字幕或改调色绕门禁。
- [x] **X3 · 质感和预算（机械）。** [双画幅实测及复现](effects-x3-evidence.md)：同一场比较 look 开关、静态/运动 blur 与无颗粒方案；验证种子、零强度路径及旧基准，记录预览/正式片导出耗时、暗部和小字对比度。未新增效果或改默认值。
  - [ ] **人工观看。** 连续播放横竖幅同场 A/B，确认暗部纹理和运动中的小字可读性，并决定哪些镜头值得使用效果。
- [x] **X4 · 镜头边界实片（机械）。** 只在固定 P0 和新片少量有叙事理由的交界启用；留最终提交的过程帧、连续片段、QC 报告、素材和音频不变的证据。[双画幅 A/B 与门禁结果](effects-x4-evidence.md)（证据片 B 的档案号对比度横幅 5.41:1、竖幅 5.00:1，均通过）。不自行循环加效果。

## 验收门

- **机械：** `node --test tests/{architecture,schema,timeline,director-intent,motion,gates,probe,render-regression}.test.mjs`；比较旧与开关两路的场景帧范围、字幕轨/旁白与 SFX 放置，已知不变区域逐像素对照，产生视觉差异的部分需实帧合成测试并保留 38 dB 回归门。帧边界用 `onevideo render --frames <start>-<end>` 补到整片独立 `qc`；`stills` / `preview` 覆盖前中后位置与安全区。按 [QC 阈值](../qc-thresholds.md)留黑段、冻结、对比度与未测报告。
- **人工：** mango 看横竖过渡连续播放而非只看中帧，判断空间是否连得上、观众能否跟上证据、闪白/模糊是否刺眼、字和出处是否真的可读。A/B 同一画面排程和声音，注明每个接受/拒绝的时间点；保留「不用效果」选项。

**非目标：** 转场 NLE 重做、全局 shader/色彩管理、自制新粒子引擎、视觉效果自动加 SFX、用视觉效果补档案或重排旁白。
