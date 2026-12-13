# 声音 A0 · 固定音频证据

## P0 冻结清单（16:9 交付原件）

原件及其早先实测的 SHA-256 来自 [Phase A 冻结清单](phase-a-baseline/frozen-inputs.json)；[恢复说明](phase-a-baseline/README.md#a1恢复与复跑)记录授权附件和恢复步骤。默认测试核对下表的路径、预期及实测 hash 记录，不把检查清单当成重新校验附件。P0 的 **9:16 MP4 和 PCM 分轨不在冻结包内**；需要先恢复获授权的 P0 附件，复用原旁白后另留产物，不能用下面的合成夹具替代。已记录的同 WAV 竖幅时序证据见 [B2](phase-b2-b4-evidence.md#b2--冻结字幕)。

| P0 路径 | SHA-256 |
| --- | --- |
| `plan/timings.json` | `fb7aa4e65f70d8408f9b274a0a1fe82b5d9ba089f93e3f3a389c5c71817f39cc` |
| `plan/timeline.json` | `e7ab1909d68b25c13797ee215472e6da5f38a572705661c2e000ed639fbd2def` |
| `public/music/bgm.wav` | `7e87ff79dec2ca351f1ab54335e6621753535766091e048de99d0335f306a91e` |
| `public/music/bgm.wav.beats.json` | `508deb98456301600e32d201f608c38bbfae61a124b97c873be23d0932928a59` |
| `public/sfx/swish.wav` | `f43d5cd431c6672e507c6b35e2bf0afcda4d7f9d7a2cf1636e40e539efd7845d` |
| `public/audio/opening.wav` | `b5799eb8efff0c3c5469c5827d879879a6fad5bd51bd836b636b9eda0c4dd875` |
| `public/audio/opening.wav.transcript.json` | `dce621541d11688542939e2a46063d90eba6fd314aeb75fbd0f55ddc194754fa` |
| `public/audio/launch.wav` | `0e55fc4113cbb7c74c0c0f595e45effd48200b3203bf21132bc1070b184cd454` |
| `public/audio/launch.wav.transcript.json` | `2a67d5f369b6d08b9f8b298eb3932a566f75eaa10c8eb42a6bb7d50ed56146cb` |
| `public/audio/bootprint.wav` | `1af501e511a393f078082a7538d410be7a2cf7df66e7c2969ff8e4f8f781fb3a` |
| `public/audio/bootprint.wav.transcript.json` | `f635c772f21cbae07788c7cc53d8dea477f1554d0ade8fa43dd0482e54809e51` |
| `public/audio/chapter.wav` | `0a95c4ea3c75dda424c43422154697b54fcb4b8404315fc55108b2d9fa449b6f` |
| `public/audio/chapter.wav.transcript.json` | `83ac2617613f771e159925dabe51a450bd2f344e3c3dca330a4ca049fa2cce05` |
| `public/audio/dates.wav` | `37d35973e4831bc64f3521d6cc8616de1b4911a5acd1027325fa9ce1d72ba7b4` |
| `public/audio/dates.wav.transcript.json` | `583ea769dfef7288b20ef898ea334d03d8c4258c4e3b48da1ab1b275a443c476` |
| `out/p0-documentary.mp4` | `d95b589f305c533a244d4002cb708c3f3b3adbd24afe29588ad8268e6aeae3c4` |
| `out/p0-documentary.mp4.qc-bounds.json` | `c4483ab3b4a4d2bf5b43b9fc5585dcce95cddb54c6a72fa9c17852c61a2442cb` |
| `plan/audio/main.json` | `ecb45a5249bfde05b5fd2201a60368d72333d0e4b8a8b24c6bbefe533262cf87` |
| `plan/audio/snapshots/ecb45a5249bfde05b5fd2201a60368d72333d0e4b8a8b24c6bbefe533262cf87.json` | `ecb45a5249bfde05b5fd2201a60368d72333d0e4b8a8b24c6bbefe533262cf87` |
| `public/audio/lines/0048136c777ab1c1.wav` | `3bb3efe8c23530b7bf686eeb55cda241fc27dbf65b81ba4153afbde10f728a3b` |
| `public/audio/lines/3a343ef94825a589.wav` | `7bf36f5ca590561eec8a2bb1a7651b593f2e9ac34b884d684099f5628811b1ca` |
| `public/audio/lines/507203609ec4c074.wav` | `18087991de010d90753bb833b5445978a313ef0f2ecdbb5fcc57938598f9665e` |
| `public/audio/lines/5b66fa884e19ce05.wav` | `6e1e98fcaea6029b9ac24124bd8237c8fd18a418dcd9c1951d9d1d325bcaf5a7` |
| `public/audio/lines/8c09d2975ec4920a.wav` | `209afda8c465e792e655f27671769c296121586a58de0fcab6108149b0890d18` |
| `out/versions/v1.mp4.stems/master.wav` | `1de3fa5244c7b34315739b870f478e5e7476d4fef2cca6f829581adcff4ab6dc` |
| `out/versions/v1.mp4.stems/music.wav` | `4be7484fe86d373625df13c7b0b1e54843aae3cf6776d3de4bc58e364b53d4e7` |
| `out/versions/v1.mp4.stems/sfx.wav` | `bc3701d0d5184ef3f06de6f3ecce218c43df88e764f6abde31e689f6209b89c2` |
| `out/versions/v1.mp4.stems/stems.json` | `5c0f86ade7b474197338ff27bbdb750971f87d60afddf94a1bf23d03ada63e87` |
| `out/versions/v1.mp4.stems/voice.wav` | `b3a749d0c1d3166bc2883d3ffadb831cd908f9c1ec44b3afa7a9d72a7a92a82e` |

对已经恢复的副本，可在仓库根运行以下命令重新核对上表的实际字节数及 SHA-256；缺文件或不匹配即失败，不调用 TTS：

```sh
ONEVIDEO_AUDIO_A0_P0_ROOT="$P0" node --test --test-name-pattern 'frozen P0 audio inventory' tests/audio-a0.test.mjs
```

## 离线双幅 A/B 夹具

[测试内嵌夹具](../tests/audio-a0.test.mjs)只用三段本地合成 PCM：一场旁白、程序音乐底和一个显式音效。主版冻结场景 WAV 及行时序；`ensureVariantTimings({ reuseOnly: true })` 把同一场景 WAV 排成较短的竖幅行，写入单独的 `plan/timings.9x16.json`，不生成竖幅 WAV。两幅都编译并快照，再通过外部交付路径调用正式混音与 AAC 封装。FFmpeg 生成与画幅相符的空白占位视频，不运行浏览器；夹具拒绝 Node 网络连接，FFmpeg 只读取本地输入，无 TTS 或模型调用。

同一配置分别关闭／开启 `soundDirection`。每种状态在两个全新的工程目录中独立运行，核对输出字节摘要。开态在钩子开头留白，关态同一窗口有音乐样本；旁白源 WAV、同画幅时序及复制的视频流不变，音乐、PCM 母带和最终 MP4 改变。母带归一使用既有逻辑，因此不要求归一后的 voice 分轨与源 WAV、或导演开关之间逐字节相同。

### 复现

在仓库根、安装好 `template` 依赖及系统 FFmpeg 后运行：

```sh
ONEVIDEO_AUDIO_A0_OUTPUT="$HOME" node --test tests/audio-a0.test.mjs
```

测试输出 `A0 artifacts` 目录；其中 `results.json` 记录实测摘要，`baseline/{off,on}/` 和 `repeat/{off,on}/` 各保留 `main.mp4`、`main-9x16.mp4`、相应的 `*.mp4.stems/`、时序和快照。未设输出目录时，测试清理临时产物。下表是 Ubuntu x86_64、Node v24.22.3、系统 FFmpeg 4.4.2、Remotion 4.0.541（内置 FFmpeg n7.1）的实测值；测试要求同工具链独立复跑一致，不把编码器或平台版本不同导致的字节差异当作输入回归。

| 产物 SHA-256 | 16:9 关 | 16:9 开 | 9:16 关 | 9:16 开 |
| --- | --- | --- | --- | --- |
| 场景源 WAV | `d8c5dc7a3c973379d4b682ad81d1e05080c6ab25540698340aed2d767339d80b` | `d8c5dc7a3c973379d4b682ad81d1e05080c6ab25540698340aed2d767339d80b` | `d8c5dc7a3c973379d4b682ad81d1e05080c6ab25540698340aed2d767339d80b` | `d8c5dc7a3c973379d4b682ad81d1e05080c6ab25540698340aed2d767339d80b` |
| 切版时序 JSON | `accc7b0dd555ed707019996ab3fd3f8cce283054655e8cc54ccfcbdd6586aac0` | `accc7b0dd555ed707019996ab3fd3f8cce283054655e8cc54ccfcbdd6586aac0` | `025d32f1892e2b01660cc320d076e5b3aaa9d4043537d6d7e76db61f439e5509` | `025d32f1892e2b01660cc320d076e5b3aaa9d4043537d6d7e76db61f439e5509` |
| 音轨 manifest / snapshot | `4db842d08d2fc9211e1787180f3e27ab01e629e5fd1d957cb417ff64a8f577a8` | `79bf4bfc42aaa7c1616f200423784c257d734a45c0870e8b7112c87b142547db` | `0897f0127d45c50065099d6df8db70fa5af1886d7d11a729e8fe4f1f85583b03` | `3e7ca6aa0f083f95036ef219f1b68e3f4bdc1a563c17066e7f217a992913a3e5` |
| voice PCM WAV | `d8834c162ce5e448cce46c26bd3e0db3b8119b8f4a530e9362cc94f5a817051f` | `603cd7e692362f0f3547c6bd2f7a9b7d152ad22963c84952b56c578253ad7656` | `d8834c162ce5e448cce46c26bd3e0db3b8119b8f4a530e9362cc94f5a817051f` | `603cd7e692362f0f3547c6bd2f7a9b7d152ad22963c84952b56c578253ad7656` |
| music PCM WAV | `b2a5b2bbbfb396f3ebe2f5504673370ba8d60892f94f6eb667656997595df1ff` | `2ac1d0acc08c0befac0f36b4a0708c3b94c7069a3dfa4a701bd75a5c73b1066a` | `b2a5b2bbbfb396f3ebe2f5504673370ba8d60892f94f6eb667656997595df1ff` | `2ac1d0acc08c0befac0f36b4a0708c3b94c7069a3dfa4a701bd75a5c73b1066a` |
| sfx PCM WAV | `da4b8d89e0abcf85f0309c9807510f908deffc48f9638c6943af401cb11de1a8` | `889d78b38354b29aa8e355163b44b24fca0f290ec8802c8347dac2f5b0205dd5` | `da4b8d89e0abcf85f0309c9807510f908deffc48f9638c6943af401cb11de1a8` | `889d78b38354b29aa8e355163b44b24fca0f290ec8802c8347dac2f5b0205dd5` |
| master PCM WAV | `64903a5086b6815370288de9fead4e7972e041e9e02a7c63ec523960f03def1c` | `eb7ca3d4717922eab9660ed5022fec42447ef44202d057df5af89127c058d5d7` | `64903a5086b6815370288de9fead4e7972e041e9e02a7c63ec523960f03def1c` | `eb7ca3d4717922eab9660ed5022fec42447ef44202d057df5af89127c058d5d7` |
| stems.json | `14a4083acab25b82956ef57a30fcad60e22647b8bbbab553455c73e38d295d8d` | `4c518a8e7f3f1351090c66d1e0cf307de4abd93fd4f84a5c3bdef516718926ac` | `4013892d1e8711603c9027f20f8893c671ce5fba3358f60743a8f2a43d64495f` | `d2629fddda1445ff58ec3f4d4c92e7801f241ea5ec1c68b30369873a4d928772` |
| 外部母带 MP4 | `2e74c41be72fa2c008fcd7e77bcd10827feb17ea671b2c0bba455e7f022018fb` | `017246c7c99a4dfd93784d04189ffec92cecd903d0ecd996785cd0c7b1f0fa63` | `98c59c33596b8372587f58091cefab796599651e938cf94797f187c443d878c9` | `34fa74ef3fc6d0b8baf4085211ffa47f97c3e05b1858f1ae86a16267e41941b4` |
| 复制的视频流 | `f96ac3afa116905627e3ea398d3837a4ba3ee07e9489b95ff661106c21cc34e8` | `f96ac3afa116905627e3ea398d3837a4ba3ee07e9489b95ff661106c21cc34e8` | `c08f817588a1ba26539199121d82ba4b18935b598e2a4aac3be2fc990551c1ba` | `c08f817588a1ba26539199121d82ba4b18935b598e2a4aac3be2fc990551c1ba` |

四份片段均为 30 fps、闭区间 `[0, 74]` 帧，PCM 及 AAC 声轨在 48 kHz 从样本 0 开始、长度 120000 样本；PCM 分轨均为双声道浮点 WAV。AAC 解码响度（关／开，两画幅相同）：-16.01／-16 LUFS，真峰 -10.14／-11.69 dBTP。这里验证的是短合成样本的时间轴和字节身份，不是 P0 双幅 QC 或真实人声试听。

- [ ] 恢复原件后验证 P0 竖幅 MP4 和 PCM。
- [ ] 人工在同响度下用耳机、手机听声音导演开／关；试听与音源许可均未签验。真实供应商验证留待 A1。
