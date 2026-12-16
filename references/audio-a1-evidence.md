# 声音 A1 · B1/B2 配音证据

## Mango relay 单句实测

对 `https://api.mangoqwq.com/v1/audio/speech` 发送了 **一次** POST，使用 `s3-pro`、默认女声 `048222d36be842f199ec8ac71993dce4` 和公开测试句「1969年7月20日，阿波罗11号在月球静海基地着陆。」。请求上限 30 秒、响应上限 8 MiB，不重试、不跟随重定向；凭据仅绑定至进程环境。

| 项目 | 结果 |
| --- | --- |
| 鉴权与额度 | HTTP **200**，此次请求被接受；未查询余额或其他生产权限 |
| WAV 大小 | 491564 字节 |
| SHA-256 | `4049fc0f8bf3fbf9cd02cfd047222c649d080cee58dab20f8fcb96436523ac18` |
| 返回头 | 44100 Hz，单声道 PCM 16-bit |
| 时长 | 约 5.573 秒（按响应大小扣除 44 字节 WAV 头、以 44100 Hz 单声道 16-bit PCM 推算，未独立解码核验） |
| 综合响度 / 真峰值 | **未测得**；收到响应后本地量测误将内存 Buffer 传给读取文件路径的 `readWav`，得到 `TypeError [ERR_INVALID_ARG_VALUE]: The argument 'path' must be a string, Uint8Array, or URL without null bytes.` FFmpeg 未运行。响应未持久化；遵守一次请求上限，没有重发。 |

- [ ] 人工核读专名、日期、咬字、停连与听感：未试听。
- [ ] Qwen3 本地 GPU 推理：离线只替换生成端，不启动 Python/CUDA，不等同于实机验收。

## 确定性离线矩阵

[`tests/audio-a1.test.mjs`](../tests/audio-a1.test.mjs) 使用合成 PCM、内存 provider 替身和临时工程，不接触凭据、外部 TTS 或冻结 P0；仍执行实际配置解析、Fish 请求组装、回退、落盘、缓存、manifest 和字幕重排逻辑。这里的 Qwen3 回退 provider（`fallbackProvider: "qwen3-tts-local"`）按现有工程 schema 写为 `tts.fallbacks: [{ provider: "qwen3-tts-local", ref, refText, device }]`，不增加同名配置字段或修改全局默认。

| 场景 | 验证结果 |
| --- | --- |
| Fish 主选与缓存隔离 | 显式 `relay/s3-pro` 发往 relay 的 `s3-pro`；裸 `relay` 是 `s3-pro-free`。仅换 provider、模型或参考音色均产生独立缓存；相同配置的命中不调用 provider，WAV 哈希不变。 |
| 两段旁白整片回退与错误归因 | Fish 第一场已经取得合成响应，第二场模拟 HTTP 429。缺参考 WAV 时分别报告 Fish 429 与 Qwen3 缺文件，不写正式旁白或 timing。补上参考后，两场都由 Qwen3 生成，逐场 WAV 哈希匹配 Qwen3 而非 Fish；核对固定模型/修订、参考与文本哈希、`plan/timings.json` 的 `voice.fallbackFor`、manifest 逐场来源/资产 SHA-256/请求指纹及 `whole-cut` 回退。 |
| 缓存与 `--only` | 命中整片 take 不调用合成；无既定 take 时 Fish 的单场失败不触发跨 provider 回退；已有 Qwen3 take 时只重做指定场，即使 Fish 已恢复也不切回，未选场 WAV 不变。 |
| 专名、数字、停顿 | 字幕保留 NASA，合成文本应用「美国宇航局」。验证日期与中文数字读法；错误年份、日期与漏读专名被标记，空转录不视为通过。650 ms 静音与句末标点把两句锚定在 0–1650 ms、2300–4000 ms。 |
| 16:9 / 9:16 同 WAV | 移除 line cache 后调用 `ensureVariantTimings`；9:16 使用独立 timing 文件，复用 16:9 WAV（SHA-256：`31301b3b41fef263b680e3a9a10e4c63321affcc2f0e961a52a467d8a07631ea`），无新合成或竖版 WAV。两处拆分点相对合成锚点（1140、3270 ms）的偏差为 **−3、+1 ms**，断言绝对值 ≤20 ms；共享语段和静音边界偏差 **0 ms**。这些是夹具测量，不是自然语音精度保证。 |

## 复现命令

从仓库根目录运行（Node.js 20+；离线测试不需要 API 密钥）：

```sh
node --test tests/audio-a1.test.mjs
node --test tests/{architecture,tts,fish,qwen3,variant,narration,bgm,sfx,sound-direction,audio-manifest,audio-mux,mix,loudness,qc,audio-a0,audio-a1}.test.mjs
npm run typecheck
```

下列命令仅供下一次获批单句实测，**会消耗额度**；它用 `parseWav` 直接量测内存响应，避免上述路径错误。以 exec 的 `env` 绑定 `{"MANGO_API_KEY": "secret:org:MANGO_API_KEY"}`（不要在终端、命令行参数或代码中写入真实密钥），使用系统 FFmpeg。

```sh
ONEVIDEO_API_BASE= node --input-type=module <<'JS'
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { parseWav } from "./cli/lib/audio/wav.mjs";
import { request } from "./cli/lib/core/http.mjs";

const key = process.env.MANGO_API_KEY;
if (!key?.trim()) throw new Error("MANGO_API_KEY is not bound");
try {
  const { status, body } = await request("https://api.mangoqwq.com/v1/audio/speech", {
    method: "POST", key, timeoutSec: 30, retries: 0, metered: true,
    followRedirects: false, httpsOnly: true, maxResponseBytes: 8 * 1024 * 1024,
    json: { model: "s3-pro", voice: "048222d36be842f199ec8ac71993dce4", response_format: "wav",
      input: "1969年7月20日，阿波罗11号在月球静海基地着陆。" },
  });
  const { sampleRate, duration } = parseWav(body, { strict: true });
  console.log({ status, bytes: body.length, duration, sampleRate, sha256: createHash("sha256").update(body).digest("hex") });
  const result = spawnSync("ffmpeg",
    ["-hide_banner", "-nostats", "-i", "pipe:0", "-af", "loudnorm=print_format=json", "-f", "null", "-"],
    { input: body, encoding: "utf8", timeout: 15000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim());
  const { input_i, input_tp } = JSON.parse(result.stderr.slice(result.stderr.lastIndexOf("{")));
  console.log({ lufs: input_i, dbtp: input_tp });
} catch (error) {
  console.error(error.message.replaceAll(key, "[REDACTED SECRET]"));
  process.exitCode = 1;
}
JS
```
