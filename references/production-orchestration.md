# 制作模式、渲染运行时与生成预算

`pipeline` 仍决定内容流程（`data-explainer`、`documentary`、`graphics`、`promo`、`shorts`）。`productionMode` 决定 `onevideo build` 在哪里停下，与内容流程无关：

| 模式 | 准备旁白、音乐、素材、时间轴后 |
|---|---|
| `draft` | 产出半分辨率草稿，不跑成片 QC。旧命令 `build --draft` 仍可用。 |
| `preview` | 产出全片分镜预览图，不渲染 MP4，即使此前已有签核。 |
| `release`（默认） | 无有效预览签核时，只出预览；有签核才渲染正片并跑 QC，发布仍须另行签核。 |

用 `onevideo init <目录> --mode preview --runtime remotion` 记录初始选择；`onevideo build --mode release` 可覆盖本次制作模式，不改项目配置或绕过门禁。`--mode` 只用于 `init` 和 `build`，独立的 `render --draft` 等命令不变。

初始化会将 `renderRuntime` 锁定在 `plan/render-runtime.json`。已有项目不必迁移，首次调用渲染命令时会锁定。当前只支持 Remotion；即使带 `--force`，不支持的运行时或与锁不符的运行时也不会自动换成 Remotion。FFmpeg 仍做剪切、转码等工作，不是第二个合成器。

## Provider 与回退

各领域登记自己的 adapter，按 `capability` 和 `supports` 选择，不把音频、素材或画面实现放到控制层。生图和生视频保持各自的模型顺序（单个 `model` 可固定，`models` 为有序回退）；视频失败时仍可用原静帧，有 URL / 检索词的素材还可回退到原来的素材来源。旁白保持 Fish `s3-pro-free` 默认、显式 `s3-pro` 付费档（只读 `FISH_AUDIO_API_KEY`）、兼容旧 Mango 配置及配置的离线 Qwen3 回退：[旁白配置](tts-pronunciation.md)。

## 生成预算（可选）

在 `onevideo.json` 开启 `cost`。下面只是字段示例，**不是服务商报价**。按实际模型、请求量和供应商合同填写每次请求的保守上界，最多六位小数：

```json
{
  "cost": {
    "budgetUsd": 3,
    "approvalThresholdUsd": 0.5,
    "ratesUsd": {
      "image/gpt-image-2.5": 0.15,
      "video/grok-imagine-video": 0.8,
      "tts/s3-pro": 0.01,
      "transcription/whisper-1": 0.01
    },
    "approvalsUsd": {
      "video/grok-imagine-video": 0.8
    }
  }
}
```

- 已配置预算的项目中，没有对应报价就不发送该付费请求。单次成本超过阈值（默认 $0.50）时，需要制片人在 `approvalsUsd` 对该能力/模型明确写入可接受的单次上限；这项批准适用于之后同类请求，不会覆盖总预算。
- 请求发出前预留额度，包括每个 take、回退模型、Mango 声音设计和逐段生成。`plan/costs.json` 以 USD 记录。接口不提供可信的美元实扣值时，账本保留预估；请求失败但可能已计费的条目记为 `uncertain`，仍占预算。被中断的 `reserved` 条目也继续占预算。不要为了重试删除账本。
- 覆盖生图、生视频提交、旁白付费档、Mango 合成、旁白发音验收的付费转写（`transcription/<模型>`），以及素材管线里使用的 `llm/<模型>` 调用（检索词、选 take、片段质检/截取）。不计 Fish 免费档、Qwen3 本地推理、缓存、素材下载或独立成片 QC。未配置预算的旧项目行为不变。有账本的项目移除 `cost` 不会解除限制。
- 计费请求忽略 `.curlrc`，且不重试、不跟随重定向。使用私有 CA 时，在环境变量 `CURL_CA_BUNDLE` 或 `SSL_CERT_FILE` 中指定 CA 证书文件路径。已确认未发送的连接错误会释放预留额度。
- 有预算的项目不派发给远程 worker：账本及其并发锁留在同一份项目目录。归档或者迁移项目时，保留 `plan/costs.json`；不要在多台机器上并行制作同一个项目的独立副本。
