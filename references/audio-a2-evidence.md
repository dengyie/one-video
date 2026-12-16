# 声音 A2 · B3/B4 配乐与拟音证据

## 同一条旁白，三组音源

离线夹具使用同一条 48 kHz 单声道 PCM16 旁白 WAV，逐字节复制到三个临时工程。三版都是 30 fps、120 帧、192000 样本的相同切版；旁白发声窗均为样本 `[0, 96000)`，SFX 均从样本 38400（0.8 秒）开始。关闭声音导演和拍点吸附，不因音源变化重新切画面或配音。

| 路径 | BGM：显式 ID、许可与来源 | SFX：显式 ID、许可与来源 |
| --- | --- | --- |
| 免费库 | `incompetech-stoic-morning`，Kevin MacLeod / Incompetech，[原始发行页](https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1100061) / [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。离线核验库内原件 SHA-256 `02a5fc0d83b57ad2b3608c677d05e79f2c64a996b3fc30e4cb2c9a041524c732`；manifest 保留原始 URL/hash、许可 URL、`commercialOk: true`、`redistributable: true`、署名及响度调整说明。 | `click-01`，Kenney，CC0；manifest 的 catalog ID、播放 SHA-256、许可和署名对应库条目及锁。 |
| AI 复用（仅离线验证） | `a2-musicgen-fixture`：用测试合成的 PCM 模拟已取得的原始 AI WAV，从本地文件导入，不运行模型。音轨标记 `AI-GENERATED`，`commercialOk: false`、`redistributable: false`。manifest 记录原始 URL/hash、`musicgen`、`facebook/musicgen-small`、夹具 revision（40 个 `a`）和权重 [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/)，不把权重许可当录音许可。提示与 seed（42）留在夹具 catalog。 | `shutter-09`：复用已入库 AudioLDM 文件，不调用模型。manifest 保留 `CC BY-NC-SA 4.0` 和原署名；catalog ID 指向 AudioLDM 模型、revision、生成参数及 `commercial_ok: false`。库中 `redistributable: true` 不代表可商用或无条件再分发。 |
| 程序预设 | 未配置外部或 AI 音源，选择 `ambient`、seed 7。manifest 记录 `configuredProvider: procedural`、`configuredPreset: ambient`、播放资产 SHA-256 与 OneVideo 程序化合成署名；beat sidecar 记录 `synth:ambient` 及 seed。 | `synth:tick`，无需曲库。manifest 以 `requestedSound`、播放路径和 SHA-256 标识音源，SFX 锁记录 `kind: synth` 与精确 ID。v1 manifest 的 SFX `provenance.kind` 为 `unknown`，不捏造第三方许可或归属。 |

各版 `plan/audio/main.json` 的三轨都核对资产路径和 SHA-256，且保留样本级放置、旁白窗、beat grid 及 ducking 设置。SFX 的详细生成与许可元数据由 manifest 的 catalog ID 联到库条目，不是 manifest 内的完整生成配方；明确授权仍需人工复核。

### 哈希

以下均为 SHA-256。PCM 哈希不含 WAV 容器头，只计混音渲染器输出的 48 kHz 双声道 float32 样本。旁白输入 WAV 与未母带处理的 voice stem 三版完全相同：

- 旁白 WAV：`893cc1119ecb5ba15bc6000f377c27c698fa01e3089742e2cffe6810979b539e`
- Voice PCM：`8d172d6fed4e290bfda2a2355cc20536ed736829b5c882a6ef6792874714bf52`
- 逐帧增益包络：`102eb383bf6b9ea58c82326fbe8050720af3a913d03f5bdbe9c04db66fa3982a`（淡入从 0 开始；旁白窗内 0.08，窗外最高 0.24）

| SHA-256 项 | 免费库 | AI 复用 | 程序预设 |
| --- | --- | --- | --- |
| BGM 播放 WAV | `26b8c19343400e743af7a6352dc30bdb9eb493b65e9bbe23c206bc1fa647152b` | `19612eedea7091224559aab1f9a393608ff87c2ce59659aac23118b1c2d8f2e7` | `7dd95db18e579b518c2df1f81b2539c795b786aa5ae6e5ccf4859041a970c491` |
| SFX 播放 WAV | `88468fedef6672ab8d93fff59dff57e51daceaf38fa671ad90a4f0c911d86976` | `e01fc28a040ebe4b6f95ee66193dc76581be6711d5510746b69cb4bb06bc5969` | `7725277cf64773922f414e807b2a2489f8cc14ead42fd5037f51712b9cae8285` |
| BGM beat sidecar | `67493272172721231d6468943aa87417c88d39a74281081c8b8a0f09a7b583cd` | `54d05b8b1747426d2127e22e3b7d00e450b1b8eba686154dc9961fce1e014d99` | `3102398dfeb700d61cc5b5c6cca58bb09d1759a9457ee2893ba25cc8f4313420` |
| Manifest beat grid | `e5314445695f4df2ab316e06f03b17f2836c823887048025e6b6051360042e20` | `6235a4e964aa6d5ce96dbb24cde5934d9254ad30c826884e6988039fbe667373` | `335c195bce5b2a106b0e110e5b0251f02c5fdf8d3ea104acc74f0ed7e542ecfc` |
| Music PCM | `f7582440ac5fc27c8664573be4a5791afb677c5d87003a59559a316253ba01c0` | `3417efd4fffebe79ed77b4bf07205b98be194a6115f471bce76adb60f2f505bd` | `46b31d43472a8198e375577420d5e521c33cf543509ffc899d56463ca0bf320e` |
| SFX PCM | `d32543834e4e55c25149047a6df4aab7856c0e7c343e4ad45cc698a455b9dedf` | `f4fd9783aa25c3bcce9ec19363680cf04c7f08c0dcf2d89e1108f6ec9d953564` | `7dbd7d5874253da7b2680b8859b622dd54733a981e67cf5dbe74f0d2f2a64884` |
| Master PCM | `f728742ffd41e633204ae9ea5bb0fdc6f41e3d403f85186b7a0efed47d98af9d` | `c43799d6b4af5df961c4a680c00cc06676b04637a4fe7b7127f81533bbe47d3d` | `c8f956c88bac3b0f904ba42513fa35da8aeaf1e4a4de11b2e05188151d6c1552` |
| `plan/audio/main.json` | `94813902c1de1244418fa08432a33245f029f427854287d0b59b7a342c32fe9b` | `937fdcc3eec33d14b8a98c83f810d606490f1a372e113c2a80d483a371a2ff3e` | `55587506e6ca4709e1685ae6c9bc10bd99542f815cef38eec7b62acb47610b48` |

## 拒绝、缓存与恢复

- **显式 ID 和缓存：** 两条 catalog BGM 的原始、播放、beat SHA-256 与收据吻合，重跑不改文件内容或 mtime；三条 SFX 的精确 ID 与锁一致，重跑不改播放 WAV 或锁。程序 BGM 不假定缓存短路；移除 WAV 重做后仍得到原 WAV 和 beat 哈希。
- **缺件或篡改：** AI 原件未缓存时明确报错，原件哈希变化时拒绝；篡改 catalog 播放 WAV 后拒绝在 cut 使用该曲，重新准备从校验缓存恢复，不静默换成程序曲。已记录 manifest 对缺失/篡改的 SFX 拒绝混音，重新准备恢复精确 ID 的字节。精确外置 ID `click-05` 缺失或哈希不符都报错，不写假锁或播放文件。
- **许可与能力边界：** 曲库校验拒绝将 CC BY-NC 曲目改标为可商用，也拒绝把 `AI-GENERATED` 的任一商用/再分发标志强设为 true。免费模式在外部下载前拦截费用未知的路径；离线缓存命中不触发生成或网络。这里验证精确许可记录与目录校验，不声称发布命令是自动许可审核器。个人使用、非商业限定和公开再分发不是同一许可。

- [ ] 真实 AI 模型生成与第三方许可/公开再分发签核。
- [ ] 人工试听与选曲、拟音效果验收。

## 复现

从仓库根目录、已安装 template 依赖的环境运行。夹具只读取仓库内的库文件，其余资产与缓存都在临时工程中；诊断输出给出各路径哈希。未改用真实片库或重跑冻结 P0。

```sh
node --test tests/audio-a2.test.mjs
node --test tests/{architecture,tts,fish,qwen3,variant,narration,bgm,sfx,sound-direction,audio-manifest,audio-mux,mix,loudness,qc,music-library,library,audio-a0,audio-a1,audio-a2}.test.mjs
npm run typecheck
```
