# 片段式视频生产架构设计（Fragment-Based Production Architecture）

> 状态：已由 Mango 确认定稿（2026-12-15），进入分期实施（本 PR 仅提交设计文档定稿，不改代码）。
> 设计基线：`origin/main`（`767eebc`，已包含净版母版 #174、节拍同步 #175、亮色默认 #176、四层合成与自绘动效 #177/#178、HUD/道具/群像 #179、抠图贴纸 #180、旁白触发与密度门 #181）及在研的两条风格管线（PR #182 `code-footage`、TASK-95 `pure-code`）。

## 1. 为什么转向片段式架构

当前仓库的 `pipelines/*.json` 把**整支视频**绑定在单一管线与单一默认风格上（如 `documentary`、`code-footage`）。这带来三个瓶颈：

1. **整片只能一套视觉语法**：长视频（3–8 分钟）如果从头到尾用同一种画面表达，中段极易审美疲劳、节奏变平；而强行把不同风格揉进同一套场景模板，又会把两类完全不同的视觉语言混脏。
2. **迭代粒度太粗**：为了打磨其中一段 30 秒的机理讲解或像素世界场景，需要频繁面对全片分镜、全片预览与全片门禁，难以对某一种风格做深度打磨。
3. **风格与全局连续性缺少显式分工**：现有 `chapterStyle` 只能切换整套主题皮肤，尚未建立「整片主题 + 递进节奏 + 连续 BGM + 片段异构管线」的顶层合同。

**目标范式**：**整片统一设计 → 片段分管线深度开发 → 全局连续性合并交付**。

- 一份完整视频被拆分为多个**片段（Fragment）**；每个片段锁定一条专属的**片段管线（Fragment Pipeline）**与一套视觉语法，项目专注把每一种 Fragment 管线做到标杆质量。
- 片段之间**不割裂**：全片共享一份主题与已确认旁白文案、一套连续演进的 BGM 与声音导演、一条层层递进的节奏曲线、一套共享视觉母题锚点，以及统一的干净母版交付契约。
- **零破坏兼容**：不声明 `fragments` 的现有单管线项目保持原有行为；`template/src/engine/Video.tsx` 继续作为薄合成根，守住 [`architecture.md`](architecture.md) 与 [`tests/architecture.test.mjs`](../tests/architecture.test.mjs) 的全部依赖边界。

---

## 2. 端到端生产工作流与停点

```
[Stage 0] 全片素材收集
   └─ materials/ + 离线来源台账（画面绝不写来源信息）
          │
          ▼
[Stage 1] 整片内容蓝图（Show Blueprint）+ 全片文案定稿
   ├─ plan/blueprint.json（主题、叙事弧、能量/节奏曲线、BGM 乐段、片段清单与管线/风格分配）
   ├─ plan/script.json（全片旁白、统一 lexicon、全局 claims，每场归属 fragmentId）
   └─ ★ 人工停点 1：确认全片文案 + 片段拆分 + 各段管线与风格
          │
          ▼
[Stage 2] 分管线深度开发各片段（可逐段或并行独立迭代）
   ├─ plan/fragments/frag-01/（pure-code 管线：独立分镜、局部资产、单段门禁与单段预览）
   ├─ plan/fragments/frag-02/（code-footage 管线：独立分镜、抠图/实拍资产、单段门禁与单段预览）
   └─ plan/fragments/frag-03/（…）
          │
          ▼
[Stage 3] 全片时间线编译合并 + 全局声音母带
   ├─ 片段顺序装配 → 统一 plan/timeline.json（单一全局时钟与节拍网格）
   ├─ 全片配音（同声线/统一语速）+ 连续演进 BGM + 全局 soundDirection + 跨段 bridge SFX
   ├─ 跨片段衔接转场 + 全片宏节奏递进门禁 + 全片独立字幕轨
   └─ 渲染干净母版 out/{name}.mp4（无字幕无水印）+ 可选 --with-overlays 带字幕版
          │
          ▼
[Stage 4] 全片 QC 与交付
   └─ ★ 人工停点 2：全片听看审片（分轨响度、停顿处 BGM、画面节奏、跨段衔接）
```

关键约束：
1. **素材先行，文案确认后才制作**：延续既有原则，Stage 0 先收集全片可用素材，Stage 1 产出的整片文案与片段蓝图必须经人工确认后，才进入 Stage 2 深度开发各片段。
2. **先单段打磨，再全片合拢**：`onevideo approve blueprint` 一次确认文案和蓝图。随后用 `onevideo fragment validate <id>`、`onevideo fragment preview <id>` 校验或预览单段，不必先制作相邻段。局部预览从零开始，不模拟全片节拍和片段交界；显式沿用前段世界的片段需用全片渲染检查。全片或权威区间渲染（`onevideo fragment render <id>`）需要当前的蓝图和分镜批准；`onevideo approve storyboard` 锁定分段分镜、元数据和资产清单。片段模式暂不支持 `upstream`。
3. **归属和顺序以蓝图为准**：按片段顺序展开的 `sceneIds` 必须与脚本场次完全相同，每段分镜也必须与自己的清单同序。`fragmentId` 可省略（从蓝图推导），手写时必须匹配。各资产 ID 在共享和局部清单中全局唯一；跨段使用的资产应放在 `plan/assets.json`。

---

## 3. 风格设计职责：谁来设计不同风格？

为了避免「每次出片都让模型临场胡乱混搭」或「每做一个片段都要人手从零调色」，风格设计拆为**四层明确分工**：

| 职责层 | 负责方 | 设计什么 | 产物与边界 |
|---|---|---|---|
| **1. 管线风格词典层**（系统级） | 仓库维护者（按“一次深做一条管线”推进） | 每条 Fragment 管线的**视觉语法包**：合法亮色配色预设、字体角色、四层（`background/content/animation/fx`）动效规范、允许的场景与组件词汇、默认转场与门禁 | `pipelines/fragments/<type>.json` + `styles/*.json` + 对应中性样片。**定义“每种风格能长什么样、不能长什么样”** |
| **2. 整片视觉导演层**（项目级） | 上游蓝图阶段（导演提示词提案 + 人工确认） | 整支视频的**风格编排方案**：每个片段选用哪条管线和哪个亮色预设、何时换风格（仅在有叙事转折/章节推进时切换）、全片共享的**视觉母题锚点（`visualAnchor`）**与首尾呼应机位 | `plan/blueprint.json` 中的 `visualAnchor` 与 `fragments[].pipeline / style / bridge`。**决定“整片风格怎么搭配、怎么统一”** |
| **3. 片段执行层**（片段级） | 单片段创作/开发阶段（受管线 schema 与门禁约束） | 片段内的具体分镜构图、角色/群像/道具/抠图贴纸、旁白触发的入场节奏、局部强调色 | `plan/fragments/<id>/storyboard.json`。**只能在所属管线的词汇内创作，不得跨管线混揉、不得切暗灰底、不得在画面写来源** |
| **4. 人工拍板层**（审批级） | Mango（项目所有者） | 在两个停点拍板：(a) 蓝图与文案（确认分哪些片段、每段选什么管线和风格）；(b) 关键片段或整片成片审看 | `state.json` 哈希锁定签核，不自动签核或自合并 |

**防“拼盘感”的三条硬规则**：
1. **单段纯血**：同一个 Fragment 内只允许使用所属管线白名单内的场景类型与组件，严禁在 `pure-code` 段里插实拍，也严禁在 `code-footage` 段里退化成纯文字卡。
2. **全片母题锚定（`visualAnchor`）**：`blueprint.json` 声明全片共享的 `accentFamily`（主强调色系）、`titleFont` / `bodyFont` 家族基线与圆角/质感基调；各片段风格预设在各自底色与布局下继承该强调色锚点，切换风格时观众仍能一眼识别是同一支视频。
3. **默认亮色铁律**：所有内置 Fragment 管线的默认预设一律采用明亮高对比配色（如 `bright-paper`、`bright-play`、`playful-collage`），禁止暗色或灰暗默认背景。

---

## 4. Fragment 管线谱系

首先区分仓库中的两层「管线」：
- **横向基础管线（6 条工程底座）**：[`references/pipelines/`](pipelines/README.md) 下的视频、滤镜/调色、特效、字幕、声音、上游——负责渲染、混音、字幕、门禁等底层能力，保持原有解耦结构不变。
- **纵向片段管线（Fragment Pipelines）**：位于 `pipelines/fragments/*.json`，面向具体内容风格，组合调用横向底座能力。

### 4.1 首批核心管线（收编两条在研风格，互不混用）

| Fragment 管线 | 对应参考与在研基线 | 适用叙事位置 | 核心视觉语法 | 素材策略 | 默认亮色预设 | 专属门禁 |
|---|---|---|---|---|---|---|
| **`pure-code`** | 参考 1《县城收入断崖》（TASK-95 在研） | 宏观比喻、机制推演、结构对照、首尾世界观 | 常驻代码世界（`tableau` 站点推拉）、游戏 UI/HUD 面板、Q 版角色与群像、引线标签与数字牌、把抽象比喻画成实景；支持首尾回到同一机位 | **禁止外部实拍/图片素材**（纯代码绘制） | `bright-play`（明亮高对比；背景层微动） | `drawn-only`（零外部媒体引用）、站点/元素密度门、HUD 可读性 |
| **`code-footage`** | 参考 2《抗生素》（PR #182 在研） | 真实案例举证、历史事件、新闻/行业实证 + 纸面拆解 | 2s 左右短切实拍（`footage` + `field-note` 角标）与亮色抠图贴纸证据板（`media`/`photo-stack`/`sticker` + 纸签/印章）+ 纸面讲解层（`canvas`/`timeline`/图表）交替 | **必须同时具备真实媒体资产与代码讲解层**；来源只存离线台账不上画面 | `bright-paper`（暖米纸张 + 衬线/清晰标注） | 实拍/图片与讲解层双必选门、零画面来源字样门、短切与事件密度门（≤3s） |

### 4.2 后续可扩展管线候选（按需一次深做一条）

| Fragment 管线 | 适用叙事位置 | 核心视觉语法 | 素材策略 | 默认亮色预设 |
|---|---|---|---|---|
| **`paper-explainer`** | 中段原理拆解、因果链、历史时间轴 | 纯矢量纸张/白板：逐步生长的因果流程图、移动圆点时间轴、数据嵌在图示旁（无实拍干扰） | 无实拍；仅矢量图标与代码图形 | `bright-paper` |
| **`collage-story`** | 人物故事、情节还原、轻松吐槽段 | AI 水彩/插画 + 透明抠图贴纸（白描边、彩色错位阴影）+ 红色印章 + 纸签标签 | 以插画与抠图贴纸为主，可配收集图 | `playful-collage` |
| **`data-motion`** | 高密度数字对比、趋势演进、规模直观化 | 竞速条、折线/对比图、实物抠图或图标组成的 `unit-grid`（随旁白计数逐个变色） | 可选实物抠图做网格单元 | `bright-play` |
| **`live-showcase`** | 开场钩子、产品/网页/游戏演示、快节奏事件 montage | 录屏/实拍快切（1.5–2.5s）+ 顶部/左上 HUD 信息条 + 放大镜/高亮框注释 | 强依赖真实视频/录屏/截图素材 | `field-journal`（亮色表面覆写） |

### 4.3 片段管线注册契约（`pipelines/fragments/<type>.json`）

每条 Fragment 管线用一个声明式 JSON 注册，供上游蓝图选择、编译器校验与门禁调度：

```json
{
  "version": 1,
  "name": "code-footage",
  "title": "代码 + 素材证据板",
  "description": "短切实拍/图片素材与亮色纸张讲解层交替。",
  "defaultStyle": "bright-paper",
  "allowedStyles": ["bright-paper", "playful-collage", "field-journal"],
  "allowedScenes": ["footage", "media", "photo-stack", "canvas", "timeline", "tableau", "bar-compare", "unit-grid"],
  "assetPolicy": {
    "mode": "required-mixed",
    "requireMediaAsset": true,
    "requireDrawnExplanation": true,
    "allowOnscreenAttribution": false
  },
  "layerDefaults": {
    "backgroundMaxDepth": 0.12,
    "requireExplicitLayers": true
  },
  "rhythmDefaults": {
    "targetEventIntervalSec": [1.2, 1.6],
    "maxStillSec": 3.0,
    "preferredFootageShotSec": [1.8, 2.6]
  },
  "gates": ["code-footage-mix", "no-onscreen-source", "event-density", "layer-calm-bg"],
  "bridgeHints": {
    "enter": { "type": "wipe", "duration": 0.45 },
    "exit": { "type": "cut" }
  }
}
```

项目级管线与 `blueprint.json` 引用的片段级管线共用素材分类和门禁函数。片段的 `allowedStyles`、`vividNightStyles`、`allowedScenes` 和 `assetPolicy` 都参与校验；有时间线时用片段自己的已编译场景检查素材和讲解内容。`code-footage-mix`、`drawn-only`、`no-onscreen-source` 对应 `assetPolicy`（门禁由策略字段启用，而非标签）；`event-density` 在时间线阶段启用片段入场密度检查，使用 `targetEventIntervalSec` 和 `maxStillSec`。

仅供创作参考、不自动应用或校验：`defaultStyle`、`layerDefaults` / `layer-calm-bg`、`preferredFootageShotSec`、`bridgeHints`。实际样式和过桥由蓝图指定。

---

## 5. 全局连续性层：多片段如何融成一支完整好片

片段自治解决“每段都精彩”，全局连续性层解决“合起来是一支完整、层层递进、一气呵成的视频”。以下五个维度**一律由全片级拥有，片段不得私自割裂**：

### 5.1 完整视频主题与叙事主线（Master Theme）
- **单一事实与剧本源**：全片共享一份 `plan/proposal.md`、`plan/intent.json`（中心问题、核心论点、证据链）和已人工签核的 `plan/script.json`（统一 `lexicon` 读音词典，避免同一专有名词在不同片段读音不一致）。
- **片段归属**：`script.json` 中每个 scene 携带 `fragmentId`，保证全片旁白按叙事逻辑连贯写作，再切给各片段做视觉实现，而不是各片段各自写词再硬拼。
- **首尾呼应机制（Callback）**：`blueprint.json` 支持声明 `callback: { fromFragment, toFragment, mode: "world-camera" | "visual-motif" }`，例如末片段回到首片段的常驻世界同一机位收束标题，形成完整闭环。

### 5.2 完备的 BGM 与全片声音母带（Whole-Film Audio & BGM）
- **全片同声配音**：所有片段共用同一配音模型与声线（Fish S3 Pro via `api.mangoqwq.com` 默认女声，整片回退 `qwen3-tts-local`）。虽然可按片段增量合成 WAV 缓存，但语速校准（`tts.tempo: "auto"`）与响度归一在全片级统一结算。
- **连续演进的 BGM 轨（Sectioned Music Arc）**：
  - **禁止按片段各自混音再拼接**（那会导致边界断音、响度跳变、情绪断裂）。
  - `blueprint.json` 声明全片 `musicArc`：
    - 简单模式：一首主 BGM 贯穿全片，由全片 `soundDirection` 按片段能量与旁白停顿动态调制包络；
    - 演进模式：同一调性/风格族的多段 BGM（`intro → groove → tension → lift → resolve`）绑定到片段区间，在片段边界按节拍做 0.8–1.5s 等功率交叉淡化（equal-power crossfade）或衔接过渡音，保持听觉连续。
- **BGM 电平与响度硬门禁**（以参考样片实测为基准，防“只剩人声”回归）：
  - 全片综合响度：`-14.0 ~ -16.0 LUFS`，真峰值 `≤ -1.5 dBTP`；
  - **停顿处 BGM 床门禁**：旁白间隙处的 BGM 电平须落在**比语音中位低 15–23 dB** 的区间内（避免 `-43 LUFS` 听不见，也不压过人声）。
- **全局声音导演与 SFX 预算**：各片段可在场景内声明局部动效 SFX，合并时汇总至全片 SFX 轨，并在片段边界按 `bridge.sfx`（riser / whoosh / impact / page-turn）自动补位；全片统一过 `cli/lib/audio/direction.mjs` 裁剪过密音效。

### 5.3 完备的节奏层层递进（Escalating Rhythm & Pacing Arc）
仅靠“单段不无聊”还不够，好视频需要**宏观节奏递进**。`blueprint.json` 为每个片段指定叙事节拍角色与目标能量等级（`energy: 1..5`）：

| 叙事阶段（`beat`） | 推荐能量（`energy`） | 目标视觉事件间隔（中位） | BGM 能量与包络 | 视觉与剪辑策略 |
|---|---:|---|---|---|
| `hook`（开场钩子） | 4 | 1.0–1.4 s | 快速进入或 0.45s 留白后起势 | 高密度抛出核心悬念与主意象 |
| `setup`（铺垫建景） | 2–3 | 1.5–1.9 s | 稳定铺底，清晰可闻 | 建立规则/世界观，背景层微动 |
| `build`（层层推进） | 3 → 4 | 1.3–1.6 s | 乐器层数或音量阶梯抬升 | 信息与视觉层次逐步叠加，跨段切风格拉高新鲜感 |
| `turn`（转折破局） | 3 → 5 | 先留白 0.3–0.5s，再切 1.1–1.4 s | `soundDirection` 短静音呼吸窗后换乐段 | 在此发生最有张力的 Fragment 风格切换 |
| `climax`（高潮爆发） | 5 | 1.0–1.3 s | 全片最高能量段 | 最高视觉事件密度、核心证据/比喻集中揭示 |
| `landing`（收束回扣） | 2 | 1.8–2.4 s | 尾段自然收束淡出 | 回到开场母题/机位，留出回味空间 |

两级节奏门禁：
1. **微观密度门（单片段即可跑）**：任意 3.0s 窗口内必须出现至少 1 个有意义的视觉事件（元素入场、状态变化、标注/印章揭示、机位切换）；背景微动不计入视觉事件。
2. **宏观递进门（全片合并时跑）**：校验相邻片段的实际视觉事件密度与 `energy` 声明是否匹配，检测“全程平坦无起伏”（如 `climax` 密度不高于 `setup`）或“后半段塌陷”并给出具体片段定位。
3. **全局统一节拍网格**：全片 BGM 只做一次节拍检测，产出的 `beats` / `downbeats` 同时供各片段内部 cue 吸附与跨片段切点吸附，保证视觉律动始终踩在同一拍子上。

### 5.4 跨片段衔接（Fragment Bridges）
- 风格切换只发生在 `blueprint.json` 显式声明的 Fragment 边界，不在片段内部乱切。
- 片段内以蓝图的 `style` 为准；可加章节标签，但 `chapterStyle` 不得与片段风格冲突。Canvas / tableau 默认不继承前片段的状态；仅可通过后一个片段的 `continueVisualState: true`，让首场 `inherit: true` 从相邻片段末场继承同场景类型、同管线、同风格的世界。
- 在前一片段写 `bridgeOut`。画面转场的优先级是下一场 `enter` → 上一场 `exit` → `bridgeOut.transition` → 意图、连续性与风格默认值。选定的转场若指定 `sfx`（含 `null` 静音）优先，否则用 `bridgeOut.sfx`，最后才是自动音效；仍遵守全片明确静音的窗口。
- `soundDirection: true` 且音乐启用时，`musicCue: "hold"` 保留原音量曲线，`lift` / `drop` 在下一场开头约一秒调整床乐增益，不重启音乐，不改节拍网格，也不覆盖语音避让或静音。全片 `music.offset` 优先于蓝图 `musicArc.defaultBgmOffset`。
- `musicArc.pauseBedDbBelowVoice: [min, max]` 在交付音轨报告 `stems.json` 测量全片暂停段的音乐 RMS 与语音 RMS 差；跳过过短、避让过渡或刻意静音的窗口，无有效语音或窗口标记为未测。不代替人工试听。
- `musicArc.mode: "sectioned"` 按 `sections[].fragments` 分组覆盖全片：每个片段恰好出现一次，且严格按蓝图顺序。每段的 `track` 是音乐库 ID 或 `public/music/` 下的相对路径（如 `music/lift.wav`）。一节可覆盖连续多个片段；换节自动发生，`musicCue: "switch-section"` 只可写在实际换节的桥接处。全片音乐配置仍控制增益与避让；固定 `music.offset` 或 `defaultBgmOffset` 只用于首节，相对于可播放区间的起点。其余节优先从首个可用小节拍开始。
- `sections[].crossfadeSec` 是**本节切出**的等功率交叠长度（0.8–1.5 秒，默认 1 秒，短节可压缩）；从下节第一帧开始，前节余音和下节开头同奏。节拍吸附在旁白和分镜时长许可内用前节的节拍找切点；切点确定后，用各节实际起点生成全片网格。手工 BPM 仍可覆盖网格。所有乐段先生成同一个采样精确的床乐，再统一做全片避让、静音和母带处理。
- `bridgeOut.transition: "crossfade"`（也可写 `{ "type": "crossfade", "duration": 0.65 }`）交叠两侧完整画面，包含各自的背景；仍服从 `enter/exit` 优先级和两侧时长上限，不改变音画时钟。`bridgeOut.chapterCard: true` 用下一片段的标题、顺序和主题在其首场显示章节卡（约 1.65 秒后退场），属于母版画面，不是字幕或水印；不插帧也不移旁白。最后一段不可声明出桥章节卡。在单段独立预览中不显示入桥章节卡。
- 主题 `callback` 仍只记录结构，不自动生成或检查机位、素材或音乐。

### 5.5 干净母版与独立字幕层（Clean Master & Captions）
- 最终交付严格保持双产物模式：**默认渲染干净母版（无字幕、无水印）**，按需 `--with-overlays` 输出带字幕合成版。
- 字幕仍由全片 `captions` 管线统一编排（短语目标时长 1.4–2.1s），不嵌入任何片段渲染器内部。

---

## 6. 技术架构与合并方案

### 6.1 关键决策：时间线级编译合并 vs 视频文件级拼接

| 维度 | 方案 A：时间线级编译合并（**推荐主路径**） | 方案 B：各片段单独渲 MP4 后 FFmpeg 拼接 |
|---|---|---|
| **跨片段转场** | 天然支持帧级叠加转场（wipe / push / dissolve / 主题过渡） | 只能硬切或二次重编码 `xfade`，易损画质与音画漂移 |
| **连续 BGM & 节拍吸附** | 全片单一时钟与节拍网格，BGM 连续包络无缝衔接 | 各段各自混音会断音；若只渲无声视频再合音，仍难做跨段帧级转场 |
| **单片段独立开发体验** | Remotion 原生支持帧区间渲染（`--fragment <id>` 只编译并渲染该片段的 `[from, to]` 帧区间），同样极快 | 天然独立渲染 |
| **字幕与净版母版** | 复用现有 `Video.tsx` 薄合成根、独立 `Captions` 轨与外部母带混音 | 需在拼接后再做二次烧录，增加一遍转码 |
| **外部非 Remotion 片段扩展** | 仍可通过 `footage` 资产直接嵌入时间线 | 原生支持 |

**结论**：采用 **方案 A（时间线级编译合并 + 单片段范围预览/缓存渲染）** 作为主路径；同时保留通过 `footage` 场景接入离线预渲染视频的通道，兼得无缝全局连续性与单片段敏捷开发。

### 6.2 项目目录结构（与现有 `plan/` 完全兼容）

```
<project>/
├── onevideo.json                  # 可选 mode: "fragmented"（省略则走原有单管线）
├── materials/                     # Stage 0 收集的原始素材（来源只进台账，不上画面）
├── plan/
│   ├── blueprint.json             # [新增] 整片蓝图：主题、视觉母题、BGM 弧线、节奏弧线、片段列表
│   ├── proposal.md                # 整片提案与导演意图
│   ├── intent.json                # 导演意图与全局 claims
│   ├── research.json              # 全片证据索引
│   ├── script.json                # 全片已签核旁白（每条 scene 带 fragmentId）
│   ├── fragments/                 # [新增] 各片段独立开发目录
│   │   ├── frag-01-hook/
│   │   │   ├── fragment.json      # 片段元数据（pipeline、style、bridge、energy）
│   │   │   ├── storyboard.json    # 该片段专属分镜（只含本片段 scenes）
│   │   │   └── assets.json        # 该片段局部素材清单（可选，与全局 assets 合并校验）
│   │   └── frag-02-evidence/
│   │       ├── fragment.json
│   │       ├── storyboard.json
│   │       └── assets.json
│   ├── timings.json               # 全片实测配音时间（支持按片段增量合成）
│   ├── timeline.json              # 合并后的统一 v1 时间线（Remotion 唯一输入）
│   └── preview.json / review.json # 全片预览与 QC（单片段预览存 plan/fragments/<id>/preview.json）
└── out/
    ├── {name}.mp4                 # 全片干净母版（无字幕、无水印）
    ├── {name}.captioned.mp4       # 可选带字幕成片（--with-overlays）
    └── fragments/{id}.mp4         # 可选单片段验收样片（onevideo render --fragment <id>）
```

### 6.3 核心 Schema 草案

**`plan/blueprint.json`（`schemas/blueprint.schema.json`）**：

```json
{
  "version": 1,
  "theme": {
    "coreQuestion": "整支视频要回答的单一主问题",
    "thesis": "全片收束的核心结论",
    "callback": { "fromFragment": "frag-01-hook", "toFragment": "frag-05-landing", "mode": "world-camera" }
  },
  "visualAnchor": {
    "accent": "#156454",
    "accentSecondary": "#87361C",
    "brightness": "bright-only",
    "captionPolicy": "unified"
  },
  "musicArc": {
    "mode": "continuous",
    "defaultBgmOffset": 0,
    "pauseBedDbBelowVoice": [15, 23]
  },
  "fragments": [
    {
      "id": "frag-01-hook",
      "title": "开场悬念",
      "pipeline": "pure-code",
      "style": "bright-play",
      "beat": "hook",
      "energy": 4,
      "targetSeconds": 25,
      "sceneIds": ["s01", "s02"],
      "bridgeOut": { "transition": { "type": "wipe", "duration": 0.45 }, "sfx": "whoosh-soft", "musicCue": "hold" }
    },
    {
      "id": "frag-02-evidence",
      "title": "真实案例证据板",
      "pipeline": "code-footage",
      "style": "bright-paper",
      "beat": "build",
      "energy": 4,
      "targetSeconds": 55,
      "sceneIds": ["s03", "s04", "s05"],
      "bridgeOut": { "transition": { "type": "push", "duration": 0.35 }, "sfx": "paper-turn", "musicCue": "lift" }
    }
  ]
}
```

### 6.4 对现有模块边界的影响（守住 `tests/architecture.test.mjs`）

| 层次 | 变更范围 | 约束与不变量 |
|---|---|---|
| **`shared/`** | 仅在需要时新增纯函数（如 `shared/rhythm-arc.mjs` 宏节奏曲线计算、`shared/music-envelope.mjs` 扩展多乐段交叉淡化） | 必须 `// @ts-check`、零外部依赖、只引同目录无连字符 `.mjs` |
| **`cli/lib/fragments/`**（新领域） | 蓝图加载、片段管线注册表读取、片段分镜/素材装配为虚拟整片输入、单片段范围切片 | 在 `tests/architecture.test.mjs` 的 `ALLOWED` 与 `references/architecture.md` 同步登记；依赖限于 `core`（只读数据与校验，不直接调渲染或 LLM） |
| **`cli/lib/timeline/`** | `compileTimeline` 接收可选 `fragments` 装配结果：为每个 scene 解析所属片段的 `theme`（复用已有 `chapterTheme` 机制）、解析跨片段 `bridgeOut` 转场与 SFX、汇总全片 `musicArc` | 输出仍是统一的 `plan/timeline.json`（向后兼容 v1，新增可选 `fragments[]` 元数据表供范围渲染与 QC 使用） |
| **`cli/lib/review/`** | 新增单片段门禁分发（按 `fragment.pipeline` 执行 `gates` 列表）、全片宏节奏递进门禁、停顿处 BGM 电平门禁 | 门禁只读时间线/音频探针，不反写创作文件 |
| **`cli/commands/`** | 新增/扩展：`onevideo blueprint`（校验与查看整片蓝图）、`onevideo fragment list/validate/preview/render <id>`；`onevideo timeline / preview / render / qc` 自动识别多片段项目 | 命令只做编排与 I/O，业务逻辑留在 `cli/lib/` |
| **`template/src/`** | **`Video.tsx` 保持薄合成根零耦合**；`Visuals.tsx` 已支持按场景 `theme` 渲染（PR #176/`chapterStyle`），仅确保跨片段切换时正确读取每场已解析的 `theme` 与 `layers` | 不引入片段逻辑、不跨轨导入、不读 `plan/fragments/` 私有文件 |

---

## 7. 分阶段实施路线（一次只深做一条管线）

严格遵循「先定完备设计文档 → 一次深度开发一条管线 → 每阶段以中性夹具实片验收」原则：

| 阶段 | 目标与交付 | 验收标准（中性夹具，不涉及宝可梦课题） |
|---|---|---|
| **Phase 0（当前 PR）** | 提交本架构设计文档，供 Mango 评审拍板 | 设计文档与决策清单确认 |
| **Phase 1 · 底座与合并器** | 落地 `schemas/blueprint.schema.json`、`pipelines/fragments/` 注册表加载、`cli/lib/fragments/` 装配器、`compileTimeline` 多片段合并、`--fragment <id>` 单段校验与预览渲染 | `npm test` + `typecheck` + `architecture.test.mjs` 全绿；单管线旧项目零回归；单片段与整片合并帧数/时钟严格一致 |
| **Phase 2 · 收编首批两条片段管线** | 把 PR #182（`code-footage`）与 TASK-95（`pure-code`）接入统一 Fragment 管线注册表，构建一支两段混编中性样片（片段 1 `pure-code` 亮色世界 + 片段 2 `code-footage` 实拍/纸面证据板） | 交付干净母版 + 带字幕版；验证同片两段风格纯血不混揉、BGM 连续不断、画面无来源字样、分轨响度达标 |
| **Phase 3 · 全局连续性深化** | 多乐段 `musicArc`、跨片段画面交叉淡化和章节卡，沿用停顿处 BGM 电平与宏节奏检查、桥接音效库。首尾呼应机位检查仍待实现。 | 用 [4 片段中性夹具](../tests/fixtures/fragment-phase3/README.md)（`hook → build → turn → landing`）验证节奏、音乐演进和双产物 QC |
| **Phase 4 · 逐条扩展新 Fragment 管线** | 按优先级一次深度开发一条：`paper-explainer` → `collage-story` → `data-motion` → `live-showcase` | 每条管线独立 PR、独立开发文档、独立中性样片与前后对比帧 |

---

## 8. 已确认决策（2026-12-15）

以下 4 项架构决策已由 Mango 全部确认定稿，作为 Phase 1–4 的固定约束：

1. **合并主路径（已确认）**：采用**时间线级编译合并**（全片统一编译渲染、支持 `--fragment <id>` 单片段独立预览与打磨，保留 `footage` 接入外部预渲染片段），不做各段出 MP4 后 FFmpeg 拼接。
2. **首批管线与下一条扩展顺序（已确认）**：Phase 2 先收编 `pure-code` + `code-footage` 跑通两段混编样片；Phase 4 优先深做 `paper-explainer` 或 `collage-story`。
3. **跨片段切换风格时的字幕样式（已确认）**：**全片统一同一套字幕样式**（仅按画面底色自动保证对比度），不随片段切换不同字幕排版风格。
4. **亮色基线与高饱和夜色边界（已确认）**：所有管线默认一律采用亮色/纸张底，严禁低饱和暗灰底；仅在蓝图显式标注 `allowVividNight: true` 时，允许 `pure-code` 启用高饱和暖光夜景预设。
