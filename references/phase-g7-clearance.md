# G7｜阿波罗十一号与冻结基准 v1 授权清查

**结论：P0 的档案画面、字体、配乐和转场音效有单项依据；旁白仍为 `not_covered`。三版横屏对照仅为本地待审候选，不是已获授权的盲评素材。v1 仍为 0/12 获准。** mango 的使用范围为纯个人、非商业；允许符合条款的 NC 音乐/音效不等于可公开、可商用或可原样转发。公开可看、免费 relay、技术 QC 通过均不等于有授权。

## P0：实际成片用料

基于 `main` `d3de6b4`，对照 [P0 素材表](../examples/p0-documentary/plan/assets.json)、[冻结基线](../examples/p0-documentary/plan/baseline.json)与工程外恢复的 `plan/timeline.json`、`plan/audio/main.json`。按 `~/memory/user_28869e/files/p0-documentary/media.json` 重校验 41/41 附件的字节数及 SHA-256，包括原成片、5 段旁白、配乐、SFX、图片、视频和 780 张 JPEG 的归档。以下短摘要取自本次实际恢复的文件；以冻结清单的完整摘要为准，不能以其他交接记录中的素材摘要代替。

### 有单项许可依据／不含外部素材

| 成片用料 | 实际来源与证据 | 适用范围及条件 |
|---|---|---|
| 火箭发射（约 00:04.27–00:13.63） | [Apollo 11, camera E-8 · NASA/Kennedy Space Center](https://commons.wikimedia.org/wiki/File:Apollo_11_launch,_video_of_engines_at_500_fps_(camera_E-8).ogv)，素材表标公有领域；`launch-film.mp4` `274e96f51a31…` 只有视频流；本地 JPEG 帧来自同一档案（tar `95e52547077c…`） | 保留 NASA/KSC 来源及对裁切、速度或着色的说明；不要暗示 NASA 背书，公有领域不授权 NASA 标识或其他第三方权利。见 [NASA 使用指南](https://www.nasa.gov/nasa-brand-center/images-and-media/) |
| 靴印照片（约 00:13.63–00:23.40） | [NASA，AS11-40-5877](https://images.nasa.gov/details/as11-40-5877)，素材表标公有领域；`bootprint-photo.jpg` `60341c15da23…` | 保留 NASA 和档案编号；同上。只注明照片记录月面靴印，不标为阿姆斯特朗第一步 |
| BGM（整片） | `bgm.wav` `7e87ff79dec2…`；冻结音轨台账的 provenance 类型是 `unknown`，但 beats sidecar 提供 `synth:documentary`、seed 7。用 [内置合成器](../cli/lib/audio/synth.mjs) 和时长 41.7 秒离线重建，完整 SHA-256 与冻结 WAV 相同 | OneVideo 算法生成，无第三方曲目、采样或模型权重；保留「OneVideo 程序化合成」 |
| SFX（00:23.007） | `swish.wav` `f43d5cd431c6…`；[项目锁](../examples/p0-documentary/plan/sfx-lock.json)与[曲库](../library/catalog.json)均匹配 `swish-03`、[Kenney RPG Audio](https://kenney.nl/assets/rpg-audio) 的 `Audio/drawKnife1.ogg` | CC0；曲库记可商用、可再分发。保留 Kenney 来源以便追溯 |
| 字幕、标题、图表字体 | 主体 Noto Sans CJK SC、标题 Noto Serif CJK SC，渲染机安装的 Noto CJK TTC，`fonts-noto-cjk` 随包版权文件及[上游](https://github.com/notofonts/noto-cjk)为 SIL OFL 1.1；模板数字栈声明 Baskerville / Georgia / Songti SC / serif，本机未安装前三者，serif 回退 DejaVu Serif（[Bitstream Vera 许可／DejaVu 修改为公有领域](https://dejavu-fonts.github.io/License.html)） | MP4 仅栅格化字形，不打包字体；另分发字体须遵守各自许可，不能将其他运行机的专有字体当作已许可资产 |
| 标题板、章节动画、图表、字幕排版及调色 | OneVideo 程序绘制；数字和日期见 [NASA 事实来源](../examples/p0-documentary/plan/research.json)。对照中的内置 `archival-warm` 和本地生成的 2×2×2 RGB `.cube` 均未导入外部 LUT。英译为本次机器撰写，不是人工审校，也未引用现成译稿 | 没有第三方图表、照片、Lottie、图标或 LUT；不得用调色或译文暗示原档案有不同内容；源内容的权利限制仍保留 |

### 待 mango 确认或替换

| 实际或备选用料 | 缺口与处理 |
|---|---|
| **实际旁白（5 段，阻断）** | `opening / launch / bootprint / chapter / dates.wav` 的 SHA-256 前缀为 `b5799eb8eff0` / `0e55fc4113cb` / `1af501e511a3` / `0a95c4ea3c75` / `37d35973e483`。冻结时序标记 Mango relay `https://api.mangoqwq.com/v1/audio/speech`、Fish `s3-pro`、女声 01 金 `048222d36be842f199ec8ac71993dce4`。未找到适用于这批请求的上游及 relay 输出许可、音色授权或声源同意依据：**个人审阅者转发、公开发布和商用均不得默认允许**。请确认实际订单/条款版本、音色权利人及允许的用途、渠道与分发范围，或改用明确授权的录音重新出三版。服务自有/免计费、模型支持该音色、Fish 标记 licensed 均不能替代授权；参考 [Fish 条款](https://fish.audio/terms/)及[项目说明](tts-pronunciation.md) |
| 其他 Fish 预设（未使用） | 女备用 `a6919549875543e5ad584e9860a63623`、男默认 `09f2e5951ea543319af82e7d2219a92c`、男备用 `830a0ce606794c01bfff33971aeab632`；不能继承女声 01 或 relay 的许可结论 |
| Qwen3 本机整片回退（未使用） | [Qwen3-TTS-12Hz-0.6B-Base](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-Base/tree/5d83992436eae1d760afd27aff78a71d676296fc) 模型许可与参考 WAV/声源授权分开。即使模型是 Apache-2.0，也须验证授权 WAV、声源同意、输出使用范围及产物摘要；避免以回退绕过旁白许可 |
| MusicGen、其他 AI、曲库及自带媒体（未使用） | [MusicGen Small](https://huggingface.co/facebook/musicgen-small) 权重为 CC BY-NC 4.0，非生成音频许可；项目目录不声明生成音频可商用或再分发。其他 AI 核对模型、服务、输入权利以及平台披露；曲库/自带素材按实际文件逐项查许可、署名、改编和转发范围。参见[授权规范](licensing.md) |

## 冻结 benchmark v1：4 原版、12 区间

从 [`samples.json`](../benchmarks/samples.json) 指定的原版 URL 下载，4/4 文件通过清单 SHA-256，比对的是原版不是 Web 转码；未改变 split、剪辑区间或授权状态。`benchmark inventory` 返回 12/12 `not_covered`。下列署名是**片级记录**，不证明所列每个区间的实际素材完全相同，或未署名内容不存在。

| 原版、范围 ID（秒，左闭右开） | 已记录来源 | 尚未覆盖 |
|---|---|---|
| `spacex-ipo-v3:1–5`（dev）：0–18 / 18–39.333 / 39.333–57.4 / 57.4–75 / 75–94 | [原版署名](https://vedio.mangoqwq.com/w/spacex-ipo-v3)：US Space Force、NASA（PD）；SpaceX 四项（CC0）；Falcon Heavy side boosters（CC BY 2.0）；Noto Emoji 动画及 Kevin MacLeod「Inspired」（CC BY 4.0） | 旁白及完整 SFX 台账；核对实际嵌入、时间码、许可链接和改编署名 |
| `spacex-ipo-v4-pilot:1–2`（dev）：0–18 / 18–37 | [原版署名](https://vedio.mangoqwq.com/w/spacex-ipo-v4-pilot)：两项 US Space Force、NASA（PD）；「Inspired」（CC BY 4.0） | 旁白、SFX、完整画面映射；不能从 v3 推断该版权利 |
| `keeper:1–4`（held-out）：0–18 / 18–36 / 36–52.3 / 52.3–70 | [原版署名](https://vedio.mangoqwq.com/w/keeper)：标记程序合成 BGM，但无与该成片字节绑定的明细 | BGM 合成证据、旁白、SFX、完整视觉台账；是故事样本，不代表事实主线 |
| `promo-demo:1`（held-out）：0–15.4 | [原版署名](https://vedio.mangoqwq.com/w/promo-demo)：`phone-home` / `phone-detail` 标为 OneVideo 自有；BGM 标记程序合成 | UI 内嵌画面、品牌及第三方内容；BGM 合成证据、旁白、SFX；不是已完成的同题材事实片 |

## 放行顺序

1. mango 确认或替换 P0 实际用的旁白，并明确是否允许传给个人用途的指定审阅者；对 v1 逐切版补实际资产、时间范围、署名及分发条件。权利决定需绑定 MP4 摘要，未知项保持 `not_covered`。
2. P0 对照是独立的 16:9 选型演练，不是冻结 v1 held-out；匹配的事实类横/竖成片尚未入库。获准后另行版本化，不更改 v1。正式比较按 [benchmark 工作流](../benchmarks/README.md)执行 `inventory/sheets/aggregate/merge`：两位审阅者分别看片、分别回表，匿名标签的映射及清查/QC 台账只交组织者。
3. 保留七维独立评分、具体时间点、五项硬门禁和未测/分歧，不算总分替代发布审批。当前无人工评分、盲评结论、发布或授权签核。
