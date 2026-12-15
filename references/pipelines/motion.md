# 手绘动作层

动作层属于画面管线。分镜可以在任意场景放置 `actors`，给代码绘制的角色、道具、图标和画内文字加动作。不增加素材下载，不修改语音或配乐，也不读取字幕管线的 cue；旁白字幕仍由原有字幕层渲染，干净母版仍不含旁白字幕和水印。跟着物体走的短词（例如「获得！」）是画内设计元素，不是旁白字幕。

## 时间交接

`storyboard.json → compileTimeline → timeline.scenes[].actors → Visuals`。动作可用场景秒数 `at`、旁白短语、具名 `cue` 或 `at: { "beat": 2 }`（从场景起点数过的第三拍）定位。沿用编译器的节拍网格和吸附窗口；`snap: false` 可固定具体时刻。未设置开始时刻则从场景起点开始。渲染只读已编译的秒数，不重新分析音频。

## 构图与动作

根演员的 `x/y` 对应画幅比例；子演员的 `x/y` 是相对父演员中心的偏移，继承父演员的平移、缩放、旋转和可见度。上层演员写在数组后面。根演员默认跟随场景镜头；`space: "screen"` 固定到画幅但仍随场景转场。演员形状按画幅短边的 `size` 比例画，不随画幅拉伸。

`actions` 是可叠加的短动作。角色可以走/跳进画面、看、指和做反应；道具可以落地回弹、沿抛物线飞行、旋转、摇晃、弹出；图标可以描边、脉冲、环绕，数字徽章可以计数。画内词可独立弹出或作为演员的子元素。动作以初始偏移到构图落点为主，因此作者可以先安排好停稳的画面，再添加动作。

```json
{
  "actors": [
    { "id": "hero", "kind": "character", "shape": "sprout", "x": 0.37, "y": 0.58, "size": 0.28,
      "actions": [{ "type": "walk", "dx": -0.5, "duration": 1.1 }, { "type": "point", "at": {"beat": 3} }] },
    { "id": "callout", "kind": "word", "parent": "hero", "x": 0, "y": -0.2, "size": 0.13, "text": "看这边！",
      "actions": [{ "type": "pop", "at": {"beat": 2} }] }
  ]
}
```

`walk/hop/throw` 的 `dx/dy` 是开始时相对落点的偏移，进入前停在起点；`height` 是相对画幅高度的弧高。若希望入场前不可见，把起点设在画外，或配合 `pop`。角色默认有呼吸和眨眼，`idle: false` 可关闭。子演员继承运动缩放但不继承父演员的画形 `size`；画内词与字幕位置由作者一并构图。

## 角色表演与口型

给发言的 `character` 加上 `"lipSync": true`；同场景未开启的角色不会跟读。若有多个角色都开启，它们会跟同一条旁白同步。可以在 `actions` 里配合旁白短语、画面 cue 或节拍安排表演：

```json
{
  "id": "hero", "kind": "character", "shape": "sprout", "x": 0.38, "y": 0.5, "size": 0.42,
  "lipSync": true,
  "actions": [
    { "type": "wave", "direction": "left" },
    { "type": "emote", "expression": "thinking", "cue": "question", "duration": 1.5 },
    { "type": "nod", "at": { "beat": 4 } },
    { "type": "emote", "expression": "wink", "at": 3.2, "direction": "right" }
  ]
}
```

`emote` 支持 `focus`（专注）、`surprise`（惊讶）、`delight`（开心）、`thinking`（思考）、`sad`（难过）、`angry`（生气）和 `wink`（单眼眨眼）。`wave`（挥手）、`nod`（点头）、`shrug`（耸肩）和已有的 `point`（指向）、`hop`（跳跃）可和表情叠加；`direction` 可选挥手或眨眼的一侧，默认右侧。表情及新手势有起落缓动，结束后回到静息姿势。

编译时通过音频领域的旁白接口读取实际会播放的场景 WAV，按时间线帧率生成 `timeline.scenes[].mouthTrack`（0–1 的张口幅度）。只分析干声，不混入音乐、音效或字幕；停顿保留闭口。没有可用 WAV 时按旁白文本与行时间估算；两者都没有时保持闭口。口型是音量驱动的张合，不是音素级对口。渲染按场景本地帧采样，转场提前出现和语音结束后的留白都不会开口。此数据只影响画面动画层，不改变干净母版、字幕合成或声音。

参考：[Remotion useCurrentFrame](https://github.com/remotion-dev/remotion/blob/main/packages/docs/docs/use-current-frame.mdx) 的 Sequence 局部时间；[Motion Canvas timingFunctions](https://github.com/motion-canvas/motion-canvas/blob/main/packages/core/src/tweening/timingFunctions.ts) 的分段回弹、过冲与缓动概念。实现用共享纯函数按场景秒数采样，不用实时物理模拟、浏览器动画状态或新增依赖，任意帧可以独立渲染。

## 验收

覆盖 schema、具名 cue 与节拍编译、动作落点、角色变形、父子矩阵及随机帧采样。渲染证据需要展示同一构图多个动作时刻，确认文字相对物体的位置和画面留白；另查干净母版与带字幕成片的输出及有声样片。
