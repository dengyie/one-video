# 声音 A3 · B5/E3 混音与交付证据

## 双幅离线实测

[`tests/audio-a3.test.mjs`](../tests/audio-a3.test.mjs) 使用固定旁白、配乐和拟音 WAV 编译两份时间线，以本地 FFmpeg 生成两份 H.264 MP4，再走实际外置音频交付。两版使用同一旁白，竖版重分字幕、更换拟音时间点、保留较长尾段。画面是测试图，不代表 P0 或实际成片；没有调用网络、TTS 或 AI 服务。

| 检查 | 16:9 | 9:16 |
| --- | --- | --- |
| 切版 / MP4 | `main` / `out/audio-a3.mp4` | `main-9x16` / `out/audio-a3.9x16.mp4` |
| 画幅与帧范围（含端点） | 64×36，30 fps，0–119 | 36×64，30 fps，0–134 |
| 交付路由 | 外置 AAC，复制 H.264，AAC 192k | 外置 AAC，复制 H.264，AAC 192k |
| PCM / AAC 时钟 | 双声道 48 kHz | 双声道 48 kHz |
| PCM 四轨 / AAC 样本边界 `[start, end)` | `[0, 192000)`，4.000 s | `[0, 216000)`，4.500 s |
| AAC 容器时钟 | PTS 0，time base 1/48000，duration_ts 192000 | PTS 0，time base 1/48000，duration_ts 216000 |
| `mix --compare` 偏移 | 0 samples（0 ms），相关系数 0.999890 | 0 samples（0 ms），相关系数 0.999998 |
| 成片 AAC 综合响度 / 真峰值 | −16.03 LUFS / −9.74 dBTP | −16.01 LUFS / −10.30 dBTP |
| 旁白窗（样本） | `[0, 144000)` | `[0, 72000)`、`[72000, 144000)` |
| 旁白窗静音 / dead-air | 混合 AAC 与旁白源均无超阈值缺句；无超阈值 dead-air | 混合 AAC 与旁白源均无超阈值缺句；无超阈值 dead-air |
| QC | PASS | PASS |

输入 WAV 为 48 kHz 单声道 PCM16；旁白 144000 样本（3.000 s）、BGM 240000（5.000 s）、SFX 9600（0.200 s）。交付的四个 WAV 是双声道 float32 PCM：逐文件核验容器时钟、样本数和非空信号；AAC 时长用 MP4 轨道的精确 time base 核验，不把编码填充当节目样本。比较从经 MP4 身份校验的 snapshot 生成新报告，涵盖同一完整样本区间；夹具断言偏移 ≤48 samples（1 ms）且相关系数 >0.99。

音频 QC 直接调用 `qc` / `qc --aspect 9:16` 共用的 `runQc`，不覆盖 [阈值](qc-thresholds.md)：−16 LUFS ±2、≤−1 dBTP、成片时长差 ≤0.5 s，静音阈值为 −45 dB / 1.2 s（短旁白行按现有规则检查）。同时查解码 AAC 与旁白源，避免由底乐掩盖缺句。

## SHA-256 与切版绑定

| 项目 | 16:9 | 9:16 |
| --- | --- | --- |
| `plan/audio/<cutId>.json` / snapshot | `6b89e0ce8145c32d3c4555acd365f5eaef133ab68c9449afce72d01c973bcc8e` | `f9adc2d226c4fde6d81d85b58644b156e79f34fdac0746e163a5773365402e0b` |
| Manifest `cutHash` | `6ef2a0021e5373bf6e31e5474baab125683444b834b82c438580183357707d47` | `7940d39b051a51ee588c75c19def9ef9368c52a035caf696f977f43af1086a6c` |
| MP4 | `1d907a4da8bfd43b4718715bf000de3aea06b3b6fc936c86a2512b534693ea9e` | `fe4db2d2e0abc97626a6037da5e269209c093241a14d37085792c298d069aefc` |
| H.264 流 | `3784d77d33a7cf55425be0d6d572a7b2890e7850e44386397757a1aa7ce49a69` | `d1a8ba9f0b495892d7a83fba9e21f831b3dd96bff073dba843e530d1eed9b816` |
| `voice.wav` | `541db1ea441ba70e6b8123f123ad3356fc9117cdad430d0cb203ff4b996d0f58` | `8d10eeceac96ddb402d025594178f5b419ca999562f4fd5cf1b05e29f7f2b8bb` |
| `music.wav` | `2e68bccfd70cc9c1560dc0d53fbe24ac91d7762fa57ec1be924383e4b0293e6d` | `54a481ff860ef091cff01f16f66ff046a49289e4bea298edd066230424fb234b` |
| `sfx.wav` | `51f2e45feeb176191096df69bb384658feb689431ec875a23ebf233b8740a78b` | `d63eb73264e2cb0edfedd095a6e72f6991a228c657a51ee05bdd4be240ad7590` |
| `master.wav` | `dbb0aa21c1be6f9a9d9abbae213e68280f7820474d02b9ef387ed48a2f6008c2` | `de7a1d8a86c346964cbefbc7f5bf647ee0062b4e9b470ac05d0fa2b1cf918d13` |
| `stems.json` | `c092d8b900abdd2dd6b40ab8a8f952f5e000addbbc584aba4436ecabf6f7bb06` | `f4610ff2b59a302ca72561f28ae5bcb8ae97cd7fb401bb407a8e0b1e0bb37230` |

共同输入 SHA-256：旁白 `3cf689ced8727fa91c32e654d8520af0e6a7a6ea11792bf31952b8699b1cd54e`、BGM `313b5d50c2bbfb92fccdf4380157ac59705fc4bdaa5a9bb47e802d4fce1ce3ae`、SFX `0cdb9012d2a742e575e8e17339d3b99e0e0ca0cc02403714b1bdd1c26333b332`。

两个方向的错版比较都被拒绝，已生成的 report 无变化；将另一版 MP4 的 QC sidecar 复制到本版，也无法获得已验证的 snapshot。外置分轨读取核验四种唯一角色、WAV SHA-256、MP4 SHA-256，并在有已验证 snapshot 时核验 manifest SHA-256 与帧范围；空分轨表、错版 manifest 引用、仅替换 WAV 三种情况皆拒绝。随后 `stems` / `stems --aspect 9:16` 从本版重建，恢复原哈希且不改 MP4。无已验证 snapshot 的旧版无版本号 sidecar 仍可按原规则读取，不宣称具备现代分轨的校验级别。

- [ ] 人工用耳机和手机在匹配响度下试听声音导演 on/off A/B，核对旁白遮蔽、拟音和音乐起落。

## 复现

从仓库根目录运行，需本地 FFmpeg 和已安装的 template 依赖。测试临时工程会清理；两条诊断 JSON 给出 MP4、manifest、stems 和 QC 实测数据。

```sh
node --test tests/audio-a3.test.mjs
node --test tests/{architecture,tts,fish,qwen3,variant,narration,bgm,sfx,sound-direction,audio-manifest,audio-mux,mix,loudness,qc,music-library,library,audio-a0,audio-a1,audio-a2,audio-a3}.test.mjs
npm run typecheck
```

夹具运行的 CLI（从夹具工程目录）：

```sh
onevideo mix --compare out/audio-a3.mp4
onevideo mix --compare out/audio-a3.9x16.mp4 --aspect 9:16
onevideo stems
onevideo stems --aspect 9:16
```
