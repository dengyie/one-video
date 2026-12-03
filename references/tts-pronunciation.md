# TTS 读音与发音修正

## Fish Audio S3 Pro（默认）

未指定 `tts.provider` 时，旁白优先使用 `fish-s3`，模型 `s3-pro-free`，默认音色为「金」。通过 `tts.voice` 选择下表的 Fish 预设，或用 `tts.referenceId` 指定 32 位音色 ID（优先于预设）。只从环境变量 `FISH_AUDIO_API_KEY` 读取密钥，不使用 Mango 或项目内配置的 key。只有显式设置 `tts.model: "s3-pro"` 才会调用付费模型，不会从免费档自动升级。现有 Mango 模型名仍用于原有 Mango 回退。Fish 支持 `tts.speed`（0.5–2），不把 Mango 的 `style` / `instructions` 发给 Fish。

| `tts.voice` | Fish 音色 |
|---|---|
| `female`（默认） | 金 |
| `female-backup` | 女声方案的备选（待确认） |
| `male` | JImmy Chang WH |
| `male-backup` | 平静从容的讲述者 |

备用预设需手动选择，不改变现有的整片回退顺序。切换音色后请运行完整的 `onevideo tts`，不要用 `--only` 混用音色。

即使平台将音色标记为 `licensed=true`，上线前仍应核对声源授权和 [Fish Audio 条款](https://fish.audio/terms/)，确认是否允许商用或再分发。免费档受[公平使用限制](https://docs.fish.audio/developer-guide/models-pricing/models/s3-pro#free-tier-s3-pro-free)，不保证容量、生产服务等级或商用授权。

Fish 缺 key、请求失败或返回无效音频时，先用项目原有的 Mango 配音（包括现有音色设计）；配置了 Qwen3 参考 WAV 与逐字稿时，再尝试独立本地复刻。没有可用回退时会明确报错。显式选择 `"provider": "fish-s3"` 则只尝试 Fish 和已配置的 Qwen3，不加隐式 Mango。要保留 Mango 主渠道，显式指定 `"provider": "mango"`。完整配音不会跨 provider 拼接，`--only` 不会切换 provider。Fish 缓存与记录包含模型和参考音色 ID。

已有、仍与原配置匹配的 Mango timings 可继续渲染；下次运行完整 `onevideo tts` 才尝试新的首选音色。

## 本地 Qwen3 音色复刻 / Local Qwen3 voice cloning

`qwen3-tts-local` independently runs Qwen3-TTS 0.6B Base at the pinned Hugging Face revision. It needs neither a Mango API key nor a Mango channel. Python is optional and is not installed by the OneVideo setup or CI. To install in a dedicated Python 3.10+ environment, from the OneVideo checkout:

```sh
python3 -m venv "$HOME/.venvs/onevideo-qwen3"
"$HOME/.venvs/onevideo-qwen3/bin/python" -m pip install \
  --extra-index-url https://download.pytorch.org/whl/cpu \
  -r cli/lib/voice/qwen3-requirements.txt
export ONEVIDEO_QWEN3_PYTHON="$HOME/.venvs/onevideo-qwen3/bin/python"
```

The first run downloads weights into the Hugging Face cache. Once cached, `HF_HUB_OFFLINE=1` runs without network. CPU is the default; `"device": "cuda:0"` requires a compatible CUDA PyTorch installation and BF16 support. The runner loads the model and prepares the clone prompt once per batch. On the test VM (four CPU threads), five Postman scenes took about two minutes to synthesize; allow at least 8 GiB of free RAM for the local runner.

In the film's `onevideo.json`, select Qwen3 for the storyboard with an authorized project-relative reference WAV and its exact transcript, then run `onevideo tts` and render normally:

```json
{
  "tts": {
    "provider": "qwen3-tts-local",
    "ref": "voice.wav",
    "refText": "这是参考音频里实际说的话。"
  }
}
```

To configure a local fallback, set `"fallbacks": [{ "provider": "qwen3-tts-local", "ref": "voice.wav", "refText": "这是参考音频里实际说的话。" }]`. Each entry can inherit or override the top-level `ref` and `refText`, and can select a device. With Fish, providing both top-level fields also enables Qwen3 automatically. Supply an existing authorized WAV; a Fish or Mango outage must not block creation of the fallback reference. With an explicit Mango primary, the ordered independent fallbacks are tried before a legacy `fallbackVoice` stock take. Re-running full TTS tries the primary again. Changing the local WAV bytes or transcript invalidates Qwen3's cached clips; use `tempo` for pace, since Mango `style`/instructions do not apply to Qwen3 Base.

The actual voice is recorded in `plan/timings.json`, versioned render logs, a sidecar tied to the rendered MP4 (including custom outputs), and the QC JSON. QC warns only if a fallback was actually used.

字幕显示 `text`，TTS 念 `speak`。默认 `speak = speakable(text, lexicon)`；需要时可以逐行覆盖。

## 自动规则（`cli/lib/core/text.mjs`）

| 写法 | 读作 |
|---|---|
| `19%` | 百分之19 |
| `×3`、`x3` | 3倍 |
| `3~5`、`3–5`、`3-5` | 3到5 |
| `——`、`—` | ，（停顿） |
| `vs`、`vs.` | 对比 |

## lexicon

`onevideo.json` 或 `script.json` 的 `lexicon` 做字面替换，长词优先：

```json
"lexicon": { "SPCX": "S P C X", "IPO": "I P O", "xAI": "x A I", "Starlink": "星链" }
```

- 字母缩写用空格隔开逐个字母念：`"IPO": "I P O"`。
- 品牌名有固定中文读法的直接替换。
- 多音字用同音字替换：`"行长": "航长"`（只改读音，字幕不变）。

## 逐行覆盖

```json
"lines": [ { "text": "2026年2月合并xAI", "speak": "二零二六年二月，合并 x A I", "pause": "clause" } ]
```

`pause` 为 `sentence`（默认 0.32s）或 `clause`（0.16s），可在 `tts.pause` 调整。

## 流程

克隆或设计音色遇到 HTTP 503 时，CLI 会退避重试；仍不可用时默认报错，不会更换音色。若允许整片改用内置音色，可在 `tts` 中显式设置 `"fallbackVoice": "白桦"`。此设置不适用于 `--only`；整片重跑可避免混用两种音色。备用音色与克隆音色分别缓存，启用备用时 TTS 和成片 QC 都会警告，`plan/timings.json` 也会记录实际音色和原请求。

1. `onevideo tts --dry`：打印每一行的 `text → speak`，不调用 API。
2. `onevideo tts --sample`：只合成第一句，确认音色、语速、音量。
3. `onevideo tts`：批量合成。每句按内容哈希缓存，改一句只重合成那一句。
4. 发现读错：改 lexicon 或该行的 `speak`，重跑 `onevideo tts`。

## 响度

整段旁白统一乘一个增益，归一化到 `tts.loudness`（默认 −16 LUFS），峰值超过 −1.5 dBFS 时用软限幅压住。各场景之间的相对音量不变。结果写在 `plan/timings.json` 的 `loudness` 里。设为 `false` 保留 TTS 原始电平。

## 密钥

Fish Audio 只使用 `FISH_AUDIO_API_KEY`，不经中继。Mango 配音和图片生成使用 OpenAI 兼容接口（默认 `https://api.mangoqwq.com/v1`；环境变量 `ONEVIDEO_API_BASE` 可把它换成同一中继的其他入口，例如内网地址）。Mango key 优先读取环境变量 `tts.keyEnv`（默认 `MANGO_API_KEY`）；仅当显式导出 `ONEVIDEO_ZCODE_PROVIDER=1` 时才查找 `~/.zcode`。脚本不打印 key。
