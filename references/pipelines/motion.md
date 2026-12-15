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

参考：[Remotion useCurrentFrame](https://github.com/remotion-dev/remotion/blob/main/packages/docs/docs/use-current-frame.mdx) 的 Sequence 局部时间；[Motion Canvas timingFunctions](https://github.com/motion-canvas/motion-canvas/blob/main/packages/core/src/tweening/timingFunctions.ts) 的分段回弹、过冲与缓动概念。实现用共享纯函数按场景秒数采样，不用实时物理模拟、浏览器动画状态或新增依赖，任意帧可以独立渲染。

## 验收

覆盖 schema、具名 cue 与节拍编译、动作落点、角色变形、父子矩阵及随机帧采样。渲染证据需要展示同一构图多个动作时刻，确认文字相对物体的位置和画面留白；另查干净母版与带字幕成片的输出及有声样片。
