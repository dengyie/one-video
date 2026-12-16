# 声音管线 · 配音、配乐与交付母带

## Rhythm sync

With `soundDirection: true`, render and preview prepare a soundtrack before compiling the cut. An existing or explicitly selected bed takes priority. Otherwise, `music.mood` (or the production preset's mood) selects an available bundled/cached catalog track; procedural music is the offline fallback. The choice is pinned in `plan/music-selection.json`. An absent `sfx` block enables the default palette; explicit cue mutes and `music.enabled: false` are respected.

For a fragmented cut with `musicArc.mode: "sectioned"`, the blueprint replaces that single-track selection. `onevideo bgm` (also prepared by render) normalizes/analyzes each source once; the compiler places each section on the film clock. The generated PCM bed includes the equal-power overlaps and is shared by the Remotion and external mixes. The audio manifest records the section IDs, planned intervals, crossfade samples and final beat grid. The normalized section bed defaults to 0.52 gain in pauses and 0.35 under speech; `music.volume` sets the bed gain and scales the default duck proportionally, while `music.duckTo` sets an explicit speech gain. Directed accents and deliberate silences still apply. See [the authoring contract](../fragment-architecture-design.md#54-跨片段衔接fragment-bridges).

The compiler uses the playback beat grid after offset and looping. Set `beats: { "bpm": 120, "phase": 0.2 }` to place the first downbeat at 0.2 seconds **in the cut**, followed by a 4/4 grid. This overrides grid analysis, not music playback speed. `beats.scenes` controls boundary/accents, and storyboard scene `snap: false` preserves a deliberate off-beat entrance. Candidates within 250 ms of a downbeat or 120 ms of another beat are accepted only if they preserve complete narration and authored duration floors; total cut length does not change.

The final visual frame and SFX start share one compiled accent. The default for a cut is a whoosh and the default for a reveal is an impact; set an overlay's `snap: true` to opt in or explicitly mute its `sfx`. Speech-window ducking stays in the existing shared envelope: music rises between phrases and effects stay below the narration.

## Fragment soundtrack

With `soundDirection: true`, add `music: { "mood": "playful", "energy": 2 }` to a storyboard scene to describe its soundtrack beat (energy is 1–5; either field can be omitted). For unsectioned cuts, the director scores one bed against the duration-weighted scene requests, using the project mood/preset when a scene has no mood. Authored section tracks replace automatic selection. The director shapes intensity at nearby downbeats without moving the picture. At a bridge, a `lift` or `drop` replaces the fragment gain for the duration of the bridge envelope; the fragment gain then resumes. Speech ducking and intentional silence still apply. Without fragment music metadata, the existing selection and mix behavior is unchanged.

New documentary projects start at `music.volume: 0.58` in pauses and `music.duckTo: 0.46` under narration, before any sound-direction evidence or energy attenuation. Existing project settings are not rewritten. Check the delivered music stem against the voice and adjust these gains for the individual cut.

Explicit track/file selections take priority and music can be disabled entirely. Automatic selection can use verified bundled or cached catalog entries, including locally generated MusicGen assets for personal projects. Set `music.allowRemote: true` to permit automatic downloads of hash-pinned free catalog tracks; a failed candidate is skipped and the existing synth presets provide the offline fallback. Rendering never starts MusicGen or uses a hosted inference endpoint. The project selection is reused only for unchanged music preferences and fragment requests; the cut manifest records the chosen source and playback placement.

Compiled motion cues include chart/counter beats. The director uses the existing tagged SFX library and variant lock, prioritizes authored cues, limits automatic density and adjacent hits, and attenuates effects in speech windows. Keep motion timing in the compiler rather than the renderer, and preserve the old explicit mute and cue settings. Verify the feature with a neutral clean and captioned cut, one matched set of PCM stems, and listening and LUFS/true-peak checks.

## 现状与目标

已有 `tts`、`narration`、独立 `bgm` / `sfx`、`mix`、`stems`；旧 `music` 仍可准备两者。[`voice/tts.mjs`](../../cli/lib/voice/tts.mjs) 编排配音、整片 provider 回退及缓存；`audio/{music,direction,mix,mux,loudness}.mjs` 管音乐/声音导演、PCM 混音与最终 AAC 封装。默认正式交付先尝试外部母带，支持 `render --legacy-audio` 和既有诊断回退，不把 Remotion 预览当外部交付 PCM。B0/B0a 有产线，仍须补 B1–B5 听验和来源/混音核对；不要求先重做声音才开始做视频。

## 模块边界

`voice → captions/audio/core`，`audio → core`，`library → audio/core`；`soundtrack → audio/core/library/review/timeline` 串接准备。[`timeline/audio-manifest.mjs`](../../cli/lib/timeline/audio-manifest.mjs) 从编译切版记录来源和放置；跨领域选择由命令编排，不让 mix 读模板、让模板跑 TTS 或让 voice 引 review。[`engine/Audio.tsx`](../../template/src/engine/Audio.tsx) 消费播放字段，声音导演 envelopes 与外部路径可复用共享纯计算。视觉 cue 是输入，不允许视觉特效通过模板移动声音。

## Schema 与兼容合同

- 项目 `tts`、`music`、`soundDirection` 和 cut 采用 `plan/timings.json` 中场景 WAV/行时序；`timeline.scenes[].audio` 指本地声源，`narration` 是全片秒区间，`sfx[].at` 用秒，`soundDirection.scenes[].music` 为帧区间 `fromFrame/toFrame` 与 `mode/gain`。声音导演仅项目明确开启才编出计划。画幅复用主 WAV 并重新安放相同声源；更短的字幕行由变体测时处理而非再合成。
- [audio-manifest schema](../../schemas/audio-manifest.schema.json) 的 v1 `plan/audio/<cutId>.json` 和内容快照保留 cut hash、帧率、48 kHz 样本时钟、源资产、放置、增益、fallback、mix/mux 信息。帧转样本按 cut 舍入；交付关联实际版本与声轨，不能以另一个切版的 stems 替代。
- 不新增 schema 或改变旧项目默认。主线新工程的 Fish S3 Pro（Mango relay）和整片 Qwen3 本地备选是 B1 的生产策略，不强改所有项目配置，不能混同一片音色。无署名授权或额度未确认则停；不提交密钥或上传私有全文。既有 fallback、缓存、声音导演关闭与 legacy 路径保持；关掉新增实验后，冻结输入的原声窗、增益、旧轨输出可复现。

## 分阶段 TODO 与验收

- [x] **A0 · 固定音频（机械）。** [冻结清单、离线双幅 A/B 与复现命令](../audio-a0-evidence.md)：记录 P0 原件 hash，并在合成夹具中验证同 WAV 的独立竖幅时序、PCM 分轨与 AAC/MP4 可复现。P0 竖幅 MP4/PCM 未入冻结包，恢复附件后另留；真实外呼及人工试听未验收。
- [ ] **A1 · B1/B2 配音。** 在获批生产测试里验证 relay 的权限/额度，核对 Fish 首选、整片 Qwen3 回退、错误归因、缓存和 fallback provenance；复核专名、数字、停连与同 WAV 的横竖字幕，记录误差而非重测冻结基准。
- [ ] **A2 · B3/B4 配乐与拟音。** 以同一旁白分别比较合法免费源、已授权可复用的 AI 音乐/音效、程序预设回退；验证显式 ID、缓存、缺文件、授权/能力限制及 provenance。不把可个人使用当对外再分发许可。
- [ ] **A3 · B5/E3 混音与交付。** `onevideo mix --compare <MP4>` 做同版比较；用 `onevideo stems` 核实 voice/music/sfx/master，分别核 `qc`、`qc --aspect 9:16` 对应母带，保留切版、音频偏移、响度报告和人审。
- **机械门：** `node --test tests/{architecture,tts,fish,qwen3,variant,narration,bgm,sfx,sound-direction,audio-manifest,audio-mux,mix,loudness,qc}.test.mjs`，加真实输出的 WAV/PCM/AAC 长度、样本边界、版别和 provenance。按 [QC 门槛](../qc-thresholds.md)记录 LUFS、dBTP 和旁白窗内静音；归一化后再做听感 A/B，不改阈值换绿灯。
- **人工门：** mango 在相同响度用耳机和手机听导演 on/off；核读音、咬字、音乐起落、拟音语义、章节留白、没有掩蔽人声或重复样音，标注可接受告警、音源许可和时间点。

**非目标：** 改视频切点、字幕样式、付费音库替代、训练新语音模型、扩展发布权限；机械响度合格不代表好听。
