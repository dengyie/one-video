# B2–B4 验证记录

基线代码：`b15d40d4638f25469fdf99dd0879b05f6e5b686e`；P0 输入来自 [#103](https://github.com/dengyie/one-video/pull/103) 的冻结清单（记忆中的 `files/p0-documentary/media.json`）。在仓库外的 P0 副本逐项核对 41 个文件的大小和 SHA-256，解包 780 帧 JPEG；仅在副本内签核输入、编译、抽帧。原成片 SHA-256：`d95b589f305c533a244d4002cb708c3f3b3adbd24afe29588ad8268e6aeae3c4`。**未调用 TTS 合成服务、未下载 MusicGen 模型、未作人工试听或完整看片。**

## B2 · 冻结字幕

原样式为项目 `line`（无显式预设）；对照组仅改展示：项目 `word-cards / documentary-bar`，`launch` 强调「1969年7月16日」「阿波罗十一号」；`dates` 场景 `kinetic / archive-strip`，强调「4天」「8天」。逐 cue 检查如下，秒数是分镜场景本地时间：

| 场景 / cue | 命中行 | 生效样式 / 预设 |
| --- | --- | --- |
| `launch`（项目继承） | 全部 | `word-cards / documentary-bar` |
| `dates.first`，`0.5` 秒 | 以发射日为起点 | `kinetic / default`（只覆盖预设） |
| `dates.landing`，短语「日期相差4天」 | 到登月这一天，日期相差4天 | `word-cards / archive-strip`（只覆盖样式） |
| `dates.return`，短语 cue 无字幕覆盖 | 到溅落这一天，日期相差8天 | `kinetic / archive-strip`（场景继承） |
| `dates.ending`，`-3` 秒 | 这里比较的是日期，不是精确飞行时长 | `line / clean-lower`（两项覆盖，保留项目词卡的分页） |

同一画幅内，`toSrt` / `toVtt` 的 UTF-8 字节及每行 `words` 在换皮前后完全相同。横竖各自比较，不把画幅适配后的字幕时序当成横版原时序。

| 画幅 | SRT SHA-256 | VTT SHA-256 |
| --- | --- | --- |
| 16:9 | `dbaa13e553e18bc4ef1c3c0fc11c86c99cd595230d26044b27653dc64cd2482b` | `b66822f1c06f774d7c0990a95bb454ca4a415f332bb178c80dacf334793e0587` |
| 9:16 | `6389e83a65b02f124542da0b5f39454a3204b81d80a79ec94e5894b7c4101d4a` | `283b550721a6538a2f5b1a5be4462a2a94aad7c6a9c80d35b0f2a5a36805a98b` |

换皮前后的 `tts --dry` 输出逐字节相同（`3d899ea4460a2ceb814adee374ad86674e204845cc7657e943fca61d864a686b`，均报告 `0 scene(s) would be synthesized`）。5 个旁白 WAV、5 个旁白缓存 WAV 与主 `plan/timings.json` 全部仍匹配冻结清单；`launch` 和 `dates` 的 9:16 缓存重用结果也分别与横版逐字节相同：

- `launch.wav`：`0e55fc4113cbb7c74c0c0f595e45effd48200b3203bf21132bc1070b184cd454`
- `dates.wav`：`37d35973e4831bc64f3521d6cc8616de1b4911a5acd1027325fa9ce1d72ba7b4`

**实帧。** 以 Noto Sans CJK SC，在同一 30 fps 输入上抽取 158、212（`launch`）、902、1012、1110（`dates`）。原版横屏、换皮横屏、换皮竖屏各 5 帧。样本中字幕板与图表标签的探针矩形不相交；目视对照的 NASA 来源条、图表柱/数值与字幕分开，术语强调及底板可辨。NASA、E-8、Apollo 11 是画面来源条的混排文本，**不是这两场的英语旁白**；同一词卡内中英、数字、量词的组合另由 [字幕测试](../tests/caption-pages.test.mjs)覆盖。已修正原实现把「1969年7月16日」切成「1969年7月16」和「日，」的问题；修复仅影响展示分页，不改合成文本或标准行。9:16 「阿波罗十一号发射／升空。」为短页实例；非法词时序且无法估算时回退整行由测试覆盖。

| 样本套组 | 5 帧实测字幕最低对比度 | 代表帧 / JPG SHA-256 |
| --- | ---: | --- |
| 16:9 原版 | 16.26:1 | `dates-1012.jpg` `e4eaddf04c4c3f2dc988a4533278125196c4c0a27677ad044a132b56179d4cdc` |
| 16:9 换皮 | 9.45:1 | `launch-158.jpg` `7b0cfe9c58aaf20309366769470912914ccf080824cc9a922f0314da2fdd9ce3`；`dates-1012.jpg` `164c5132ec89c25a9d273957a8a309725f580e83319022c01076619423be326f` |
| 9:16 换皮 | 9.42:1 | `launch-158.jpg` `5c5bbb21656ea163e628e8ee080f07d5e11676b0dbb99fb0e8d3e6eef38461c8`；`dates-1012.jpg` `77b6d033c356000992034bc6d1612c218153f023d262ff648cb5322545930997` |

复核入口：横版 `onevideo timeline`；竖版 `withAspect(loadProject(), "9:16")`、`ensureVariantTimings(project, { reuseOnly: true })`、`checkProject(project)`。两版使用 `node template/stills.mjs <job.json>`，传对应 timeline、冻结 public 目录、上述全局帧、`probe: true`、`contrastDir`、`scale: 0.5`；用 `regionContrast` 读取同帧去文字底图。结果只覆盖所列帧，不推断全片。原有 `bootprint` 语速、`dates` 节奏、素材密度和竖版实拍放大提示未在本阶段改动。

**时序来源（场景内秒）。** 用 `findPauses` 扫冻结 WAV（10 ms 窗，至少 90 ms，阈值取 PCM 250 与峰值 4% 的较大值）。例如 `launch` 2.07–2.47、4.44–4.80；`dates` 3.02–3.35、6.39–6.57、7.93–8.19。它们是低能量区间而非词边界。下表把不传实测词输入时的加权插值与独立冻结 `faster-whisper-small` sidecar（经 WAV SHA 校验）对照，按术语首段锚点匹配：

| 词首 | 插值 ms | ASR ms | 插值 − ASR ms |
| --- | ---: | ---: | ---: |
| `launch` · 7（月） | 1239 | 1020 | +219 |
| `launch` · 16（日） | 1676 | 1460 | +216 |
| `launch` · 阿波罗 | 2470 | 2380 | +90 |
| `dates` · 日期（第一次） | 3350 | 3340 | +10 |
| `dates` · 四 | 4192 | 4160 | +32 |
| `dates` · 日期（第二次） | 6570 | 6600 | −30 |
| `dates` · 八 | 7436 | 7360 | +76 |
| `dates` · 不是 | 10110 | 9840 | +270 |

ASR 不是人工真值：例如 `dates` 把「溅落」识成「见诺」，且最后的 ASR 词首早于低能量区间。主版编译优先使用冻结时序里的转写对齐词，而非表中的无输入插值；竖版缓存重算的词边界亦不等于 ASR 真值。未作独立 CTC/人工标注、固定窗口视频或听读复核，不能给出真实词首误差、英语读音或主观可懂度结论。

## B3 · BGM 路径

| 路径 | 选择、许可与来源 | 原始 SHA-256 / 播放 WAV SHA-256 |
| --- | --- | --- |
| 免费授权曲 | `incompetech-stoic-morning`，Kevin MacLeod，[来源](https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1100061) / [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)，曲库标签 hopeful/uplifting，79.05 BPM。打包 MP3 离线导入，播放 48 kHz 双声道。 | `02a5fc0d83b57ad2b3608c677d05e79f2c64a996b3fc30e4cb2c9a041524c732` / `26b8c19343400e743af7a6352dc30bdb9eb493b65e9bbe23c206bc1fa647152b` |
| 可复用 AI 路径（夹具） | `musicgen-fixture`，标记 `AI-GENERATED`，不作成品授权声明；模型 `facebook/musicgen-small`，模拟 revision 为 40 个 `a`，记录权重 CC BY-NC 4.0、提示 `Soft documentary underscore`、seed 42。由单测注入确定性 PCM，并非模型推理。 | `034c4ee65df7ef637d8339cc649d595a9c41e021772d48b7b9ca2091d6eb01e5` / `471cb534aa2634ecb96ad1aecb1da46bf8f6f263c28f35eb18c276d6496a24dd` |
| 手动程序降级 | P0 冻结 `synth:documentary`，seed 7，60 BPM；测试另覆盖显式 `pulse` / `ambient`，不是缺曲自动换轨。 | 程序生成无外部原曲 / `7e87ff79dec2ca351f1ab54335e6621753535766091e048de99d0335f306a91e` |

[曲库测试](../tests/music-library.test.mjs)覆盖缺失/坏哈希打包源、坏哈希下载、未知 ID、未缓存 AI、原始 AI WAV 哈希不匹配和已校验缓存复用；另用 NC 夹具验证非商业可选、拒绝将 NC 标成可商用，录音许可与权重许可分开。校验失败不会悄悄替换为已有程序曲。[BGM CLI 测试](../tests/bgm.test.mjs)覆盖 9:16 复用相同播放 WAV 和出处、拒绝读取篡改副本且不更新竖版记录；[时间线测试](../tests/timeline.test.mjs)和 AI 循环夹具检查 beat cue 与 48 kHz 样本网格。真正 MusicGen 生成、实际选曲与成片切点的听感、是否吞字均未核验。

## B4 · SFX 锁与分层

[SFX 测试](../tests/sfx.test.mjs)覆盖以下实际播放 WAV，对照 `plan/sfx-lock.json` 的 ID、SHA-256 和音轨清单，不把选用当作试听。

| ID | 来源 / 许可 | SHA-256 |
| --- | --- | --- |
| `click-01` | 库类别 `click` 默认，CC0 | `88468fedef6672ab8d93fff59dff57e51daceaf38fa671ad90a4f0c911d86976` |
| `shutter-09` | 已入库 AudioLDM，CC BY-NC-SA 4.0 | `e01fc28a040ebe4b6f95ee66193dc76581be6711d5510746b69cb4bb06bc5969` |
| `synth:tick` | 程序合成 | `7725277cf64773922f414e807b2a2489f8cc14ead42fd5037f51712b9cae8285` |

外置 `click-05` 以“文件缺失”和“存在但 WAV 哈希不符”两种状态分别跑精确 ID 与已有锁；均拒绝且不覆盖现有 `click.wav` 或锁。未锁类别的可用候选降级见 [库测试](../tests/library.test.mjs)；已有自定义 WAV 和重新选择类别的行为见 SFX 测试。独立重跑 BGM 改变配乐但锁和 SFX WAV 逐字节不变；更换 SFX 后重跑不改变配乐 WAV、节拍 sidecar 或音乐轨记录。测试用离线生成的旁白 WAV 和数值/短语视觉 cue 核对 WAV、旁白采样区间、SRT/VTT、场景及画面 cue 不动；显式依赖音乐节拍的画面 cue 不属于不变合同。未按动作、材质、情绪、时长逐项试听，未请求运行时生成或新增外置素材，也未作 B5 试听。
