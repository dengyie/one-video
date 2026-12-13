# S0 · B2 字幕冻结夹具

从仓库根目录生成 PCM 和清单；不用浏览器、TTS、ASR 或网络：

```sh
out="$(mktemp -d "$HOME/onevideo-captions-s0.XXXXXX")"
node tests/fixtures/captions-s0/fixture.mjs "$out"
cmp tests/fixtures/captions-s0/manifest.json "$out/manifest.json"
node --test tests/captions-s0.test.mjs
```

[清单](manifest.json)冻结同一份 4 秒单声道 PCM、场内行与词区间、四段 200–300 ms 静音，以及全片零起始采样帧。PCM 脉冲代替发声；词时是固定测试输入，不是 ASR 或真实旁白的测量。显式行表（含一处行内换行）须在 16:9 和 9:16 核对一致才复用 WAV 和词时；词卡可以重新分页，SRT/VTT 的原文和标准行时码不能变。

词首和词尾按首个不早于边界的帧采样。表中也固定硬切两侧、显式换行两侧，以及四种底板和渐变的采样帧。测试核对 v1 时间线和渲染器共用的字幕呈现逻辑；不声称已做实帧或人审。P0 真实音轨与双画幅成片验收仍留到 S2。
