import { join } from "node:path";
import { ffprobe, run } from "../core/ffmpeg.mjs";
import { apiBase } from "../core/http.mjs";
import { IMAGE_SIZE, VIDEO_DEFAULTS } from "../generate/common.mjs";
import { generateImage } from "../generate/image.mjs";
import { generateVideo } from "../generate/video.mjs";
import { clipFrames, framesDir } from "./media.mjs";

export function shotSourceProviders(config, costs) {
  const baseUrl = apiBase();
  const image = {
    id: `openai-image-v1:${baseUrl}:gpt-image-2`,
    kind: "image",
    async generate({ prompt, dir, aspect }) {
      const size = aspect === "16:9" ? "1536x1024" : IMAGE_SIZE[aspect];
      const asset = await generateImage({ id: "media", generate: prompt }, {
        dir: join(dir, "assets"), aspect, costs, defaults: { baseUrl, model: "gpt-image-2", keyEnv: "OPENPET_IMAGE_API_KEY", size },
      });
      const picture = (await ffprobe(join(dir, asset.file))).streams.find((s) => s.codec_type === "video" && s.width && s.height);
      if (!picture) throw new Error("image endpoint did not return a decodable image");
      return { file: asset.file, author: asset.author, width: picture.width, height: picture.height };
    },
  };
  const relay = {
    id: `relay-video-v1:${baseUrl}:${VIDEO_DEFAULTS.models.join(",")}`,
    kind: "video",
    async generate({ prompt, dir, aspect }) {
      const { file, author, width, height } = await generateVideo({ id: "media", generate: prompt }, {
        publicDir: dir, aspect, costs, defaults: { baseUrl, inspect: false },
      });
      return { file, author, width, height };
    },
  };
  const local = {
    id: `local-ken-burns-v1:${image.id}`,
    kind: "video",
    async generate({ dir, aspect, image: still }) {
      const size = { "16:9": [1280, 720], "9:16": [720, 1280], "1:1": [720, 720], "4:5": [720, 900] };
      const [width, height] = size[aspect] ?? size["16:9"];
      const file = "assets/media.mp4";
      await run("ffmpeg", ["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-filter_threads", "1", "-i", await still(), "-vf",
        `scale=${width * 2}:${height * 2}:force_original_aspect_ratio=increase,crop=${width * 2}:${height * 2},zoompan=z='1+0.08*on/179':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=180:s=${width}x${height}:fps=30`,
        "-frames:v", "180", "-an", "-c:v", "libx264", "-threads", "2", "-pix_fmt", "yuv420p", join(dir, file)]);
      await clipFrames(join(dir, file), join(dir, framesDir(file)));
      return { file, width, height, author: "local-ken-burns" };
    },
  };
  return { "ai-image": [image], "ai-video": config.visualSources?.videoProvider === "local" ? [local] : [relay, local] };
}
