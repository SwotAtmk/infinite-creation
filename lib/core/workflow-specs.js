import fs from 'node:fs';
import path from 'node:path';
import { WORKFLOWS_DIR, HW_PRESETS, hardwareMode } from './config.js';
import { VIDEO_RESOLUTION_MP, R2V_UPSCALE_SCALE, R2V_UPSCALE_BASE_RESOLUTION, RUNNINGHUB_WORKFLOWS } from '../shared/index.js';
import { Workflows } from './db.js';

// —— 三个默认工作流的「工作流规格」（hand-written，保证语义角色准确） ——
// GGUF 图片工作流的 Q8_0 / Q4_K_M 双规格工厂：两套权重共用同一张图（节点号、字段全一致），
// 只有 sourceFile 里的 unet 不同。默认 id（不带 _q4）用 Q8_0，质量优先；_q4 省显存。
function ggufPair({ id, kind, name, description, files, roles, prune }) {
  const make = (suffix, quant, sourceFile) => ({
    id: id + suffix,
    kind,
    hw: 'amd',
    name: name + ' (GGUF ' + quant + ')',
    description: description.replace('{quant}', quant),
    sourceFile,
    roles,
    ...(prune ? { prune } : {}),
    outputs: ['SaveImageAdvanced'],
  });
  return [make('', 'Q8_0', files.q8), make('_q4', 'Q4_K_M', files.q4)];
}

// hyperflow 的四条 H3 视频工作流节点号一致（5 = 承载节点，8 = 随机噪波，14 = 保存），
// 只有 ref2v 额外带 115 ResolutionSelector，其余三条宽高直写 5（由 videoSizeFor 折算后注入）。
const HF_VIDEO_ROLES = {
  positive_prompt: { node: '5', field: 'prompt' },
  // length 是帧数（24 fps、17n+5），seconds 由 mapRoleValue 的 frames 换算
  seconds: { node: '5', field: 'length', frames: true },
  width: { node: '5', field: 'width' },
  height: { node: '5', field: 'height' },
  seed: { node: '8', field: 'noise_seed' },
  filename_prefix: { node: '14', field: 'filename_prefix' },
};

export const DEFAULT_SPECS = [
  {
    id: 'minimax_h3_r2v',
    kind: 'r2v',
    name: 'MiniMax H3 Ref2VA 视频',
    description: '参考图/参考音生成带语音的视频（MiniMax H3 Easy 全能参考范式）',
    sourceFile: 'MiniMax_H3_Easy_r2v.json',
    roles: {
      positive_prompt: { node: '2', field: 'prompt' },
      seconds: { node: '2', field: 'seconds' },
      resolution: { node: '2', field: 'resolution' },
      aspect_ratio: { node: '2', field: 'aspect_ratio' },
      mode: { node: '2', field: 'mode', map: { text: 'image', first_last: 'image' } },
      width: { node: '2', field: 'width' },
      height: { node: '2', field: 'height' },
      seed: { node: '6', field: 'noise_seed' },
      filename_prefix: { node: '12', field: 'filename_prefix' },
    },
    media: {
      targetNode: '2',
      mediaField: 'media_',
      typeField: 'media_type_',
      loaders: { image: { class: 'LoadImage', field: 'image' }, audio: { class: 'LoadAudio', field: 'audio' }, video: { class: 'LoadVideo', field: 'file' } },
      reusePool: { image: ['15', '32'], audio: ['26'], video: [] },
      maxImages: 9,
      maxAudioVideo: 3,
    },
    outputs: ['SaveVideo', 'SaveImage'],
  },
  {
    id: 'krea2_hyperreal_t2i',
    kind: 't2i',
    hw: 'nvidia',
    name: 'Krea2 超写实文生图',
    description: '文生图（Krea2 Hyperreal，超写实 8K，支持角色三视图设定图）',
    sourceFile: 'krea2_hyperreal_2608.json',
    roles: {
      positive_prompt: { node: '102', field: 'text' },
      width: { node: '100', field: 'width' },
      height: { node: '100', field: 'height' },
      seed: { node: '96', field: 'seed' },
      filename_prefix: { node: '95', field: 'filename_prefix' },
    },
    outputs: ['SaveImage'],
  },
  {
    id: 'qwen_image_edit_2511_i2i',
    kind: 'i2i',
    hw: 'nvidia',
    name: 'Qwen-Image-Edit-2511 图生图',
    description: '图生图/图像编辑（Qwen-Image-Edit-2511，参考图 + 编辑指令）',
    sourceFile: 'image_qwen_image_edit_2511_i2i.json',
    roles: {
      positive_prompt: { node: '170:151', field: 'prompt' },
      seed: { node: '170:169', field: 'seed' },
      image: { node: '41', field: 'image' },
      filename_prefix: { node: '9', field: 'filename_prefix' },
    },
    outputs: ['SaveImage'],
  },
  {
    id: 'qwen_image_2_1_t2i_api',
    kind: 't2i',
    hw: 'nvidia',
    name: 'Qwen-Image 2.1 文生图',
    description: '文生图（Qwen-Image 2.1 int8 原版，英伟达显卡适配）',
    sourceFile: 'image_qwen_image_2_1_t2i_api.json',
    roles: {
      // 同 GGUF 版：prompt 直写 TextEncodeQwenImage21（459:452），覆盖模板里 TextGenerate 扩写链的连线
      positive_prompt: { node: '459:452', field: 'prompt' },
      negative_prompt: { node: '459:452', field: 'negative_prompt' },
      width: { node: '459:456', field: 'width' },
      height: { node: '459:456', field: 'height' },
      seed: { node: '459:458', field: 'seed' },
      filename_prefix: { node: '461', field: 'filename_prefix' },
    },
    // 模板自带的 LLM 提示词扩写链（TextGenerate/PreviewAny/PrimitiveStringMultiline/切换节点）：prompt 被直写后即孤立
    prune: ['459:471', '459:472', '459:473', '459:474', '459:475'],
    outputs: ['SaveImageAdvanced'],
  },
  {
    id: 'qwen_image_2_1_i2i_api',
    kind: 'i2i',
    hw: 'nvidia',
    name: 'Qwen-Image 2.1 图生图',
    description: '图生图/图像编辑（Qwen-Image 2.1 int8 原版，英伟达显卡适配，参考图 + 编辑指令）',
    sourceFile: 'image_qwen_image_2_1_image_edit_api.json',
    roles: {
      positive_prompt: { node: '459:474', field: 'prompt' },
      negative_prompt: { node: '459:474', field: 'negative_prompt' },
      image: { node: '470', field: 'image' },
      seed: { node: '459:458', field: 'seed' },
      filename_prefix: { node: '461', field: 'filename_prefix' },
    },
    // 模板只含一张参考图（470），直写 prompt 后 TextGenerate 扩写链自然孤立，无需显式 prune
    outputs: ['SaveImageAdvanced'],
  },
  {
    id: 'qwen_image_2_1_panorama_i2i',
    kind: 'i2i',
    hw: 'nvidia',
    name: 'Qwen-Image 2.1 全景（Pano360 LoRA）',
    description: '单张场景图 → 360° 等距柱状全景图（Qwen-Image 2.1 + pano360_qwen21_edit_v1 LoRA，2:1 空 latent）',
    sourceFile: 'image_qwen_image_2_1_panorama_api.json',
    roles: {
      positive_prompt: { node: '459:474', field: 'prompt' },
      negative_prompt: { node: '459:474', field: 'negative_prompt' },
      image: { node: '470', field: 'image' },
      width: { node: '459:456', field: 'width' },
      height: { node: '459:456', field: 'height' },
      use_empty_latent: { node: '459:468', field: 'switch' },
      seed: { node: '459:458', field: 'seed' },
      filename_prefix: { node: '461', field: 'filename_prefix' },
    },
    outputs: ['SaveImageAdvanced'],
  },
  // —— plan3 环境（AMD/RDNA3 推荐）：https://github.com/happymy/MinimaxH3-7900xtx/tree/master/plan3 ——
  // 工作流文件来自该仓库 plan3/（GGUF unet + Qwen-Image 2.1 + H3 8B + HyperFlow），
  // 模型与节点与旧的 Easy / int8 方案不通用，两套不要混跑；老规格保留下拉里供切回。
  // 同一种图各带 Q8_0 / Q4_K_M 两个权重，图结构（节点号、字段）完全一致，只有 unet_name 不同，
  // 所以用工厂摊成两条规格，避免手写两份后漂移。默认 id（不带 _q4）用 Q8_0。
  ...ggufPair({
    id: 'qwen_image_2_1_t2i_gguf',
    kind: 't2i',
    name: 'plan3 · Qwen-Image 2.1 文生图',
    description: '文生图（Qwen-Image 2.1 GGUF {quant} 量化版，本机显卡适配）',
    files: { q8: 'qwen_image_2_1_t2i-Q8_0_gguf_api.json', q4: 'qwen_image_2_1_t2i_gguf_api.json' },
    roles: {
      // prompt 走 TextEncodeQwenImage21（真正喂给采样器的编码节点），覆盖模板里 TextGenerate 扩写链的连线
      positive_prompt: { node: '459:452', field: 'prompt' },
      negative_prompt: { node: '459:452', field: 'negative_prompt' },
      width: { node: '459:456', field: 'width' },
      height: { node: '459:456', field: 'height' },
      seed: { node: '459:458', field: 'seed' },
      filename_prefix: { node: '461', field: 'filename_prefix' },
    },
    // 模板自带的 LLM 提示词扩写链（TextGenerate/PreviewAny/PrimitiveStringMultiline）：prompt 被直写后即孤立
    prune: ['459:471', '459:472', '459:475'],
  }),
  ...ggufPair({
    id: 'qwen_image_2_1_i2i_gguf',
    kind: 'i2i',
    name: 'plan3 · Qwen-Image 2.1 图生图',
    description: '图生图/图像编辑（Qwen-Image 2.1 GGUF {quant} 量化版，参考图 + 编辑指令）',
    files: { q8: 'qwen_image_2_1_image_edit-Q8_0_gguf_api.json', q4: 'qwen_image_2_1_image_edit_gguf_api.json' },
    roles: {
      positive_prompt: { node: '459:474', field: 'prompt' },
      negative_prompt: { node: '459:474', field: 'negative_prompt' },
      image: { node: '470', field: 'image' },
      seed: { node: '459:458', field: 'seed' },
      filename_prefix: { node: '461', field: 'filename_prefix' },
    },
    // 475 是模板里第二张参考图（服装图），本流程只传一张：留着会因文件不存在被 ComfyUI 拒
    prune: ['475'],
  }),
  ...ggufPair({
    id: 'qwen_image_2_1_bgremove_gguf',
    kind: 'i2i',
    name: 'plan3 · Qwen-Image 2.1 背景移除',
    description: '抠图：给定一张图，去掉背景输出带透明通道的 PNG（Qwen-Image 2.1 GGUF {quant} 量化版）',
    files: { q8: 'qwen_image_2_1_background_removal-Q8_0_gguf_api.json', q4: 'qwen_image_2_1_background_removal_gguf_api.json' },
    roles: {
      positive_prompt: { node: '459:474', field: 'prompt' },
      negative_prompt: { node: '459:474', field: 'negative_prompt' },
      image: { node: '470', field: 'image' },
      seed: { node: '459:458', field: 'seed' },
      filename_prefix: { node: '461', field: 'filename_prefix' },
    },
  }),
  {
    id: 'minimax_h3_r2v_gguf',
    kind: 'r2v',
    hw: 'amd',
    name: 'plan3 · MiniMax H3 参考转视频 (GGUF 8B)',
    description: '参考图/参考音生成带语音的视频（MiniMax H3 8B GGUF 量化版，本机显卡适配）',
    sourceFile: 'hyperflow_ref2v_clipproj_8b.json',
    roles: {
      ...HF_VIDEO_ROLES,
      aspect_ratio: { node: '115', field: 'aspect_ratio', map: {
        '1:1': '1:1 (Square)', '2:3': '2:3 (Portrait Photo)', '3:2': '3:2 (Photo)',
        '3:4': '3:4 (Portrait Standard)', '4:3': '4:3 (Standard)',
        '9:16': '9:16 (Portrait Widescreen)', '16:9': '16:9 (Widescreen)', '21:9': '21:9 (Ultrawide)',
      } },
      // 项目里的 360P/480P/720P/768P/1080P/2K/4K 标签 → ResolutionSelector 的 megapixels 目标
      // （表在 lib/shared/index.js，与界面下拉、写入校验共用一份，避免各写一份漂移）
      resolution: { node: '115', field: 'megapixels', map: VIDEO_RESOLUTION_MP },
      // custom 分辨率由 width/height 直写 5，此时 115 ResolutionSelector 变孤立并被剪掉
    },
    media: {
      targetNode: '5',
      // MiniMaxH3ReferenceToVideo 的四组 Autogrow 输入，各自独立编号，从 0 起
      fieldsByType: {
        image: 'ref_images.ref_image_',
        audio: 'ref_audios.ref_audio_',
        video: 'ref_videos.ref_video_',
        videoAudio: 'ref_video_audios.ref_video_audio_',
      },
      reusePool: { image: ['20', '21'] },
      maxImages: 9,
      maxAudioVideo: 3,
    },
    outputs: ['SaveVideo'],
  },
  // 同一套 hyperflow 8B 权重按「模式」各一条工作流：文生 / 图生（首帧）/ 首尾帧。
  // 宽高直写节点 5，没有 ResolutionSelector，像素尺寸由 lib/shared 的 videoSizeFor 折算后注入。
  {
    id: 'minimax_h3_t2v_gguf',
    kind: 'r2v',
    hw: 'amd',
    name: 'plan3 · MiniMax H3 文生视频 (HyperFlow 8B)',
    description: '文生视频：只给提示词，不带任何参考素材（HyperFlow 8B）',
    sourceFile: 'hyperflow_t2v_clipproj_8b.json',
    roles: HF_VIDEO_ROLES,
    outputs: ['SaveVideo'],
  },
  {
    id: 'minimax_h3_i2v_gguf',
    kind: 'r2v',
    hw: 'amd',
    name: 'plan3 · MiniMax H3 图生视频 (HyperFlow 8B)',
    description: '图生视频：第一张图当首帧（HyperFlow 8B）',
    sourceFile: 'hyperflow_i2v_clipproj_8b.json',
    roles: HF_VIDEO_ROLES,
    // 模板里 20 号 LoadImage 已经接到节点 5 的 first_frame；只改写文件名，
    // 没有图片时它会被删掉（连线随 pruneWorkflow 一起清掉）
    media: { slots: [{ node: '20', field: 'image' }] },
    outputs: ['SaveVideo'],
  },
  {
    id: 'minimax_h3_flf2v_gguf',
    kind: 'r2v',
    hw: 'amd',
    name: 'plan3 · MiniMax H3 首尾帧视频 (HyperFlow 8B)',
    description: '首尾帧生视频：第 1 张图当首帧、第 2 张当尾帧（HyperFlow 8B）',
    sourceFile: 'hyperflow_flf2v_clipproj_8b.json',
    roles: HF_VIDEO_ROLES,
    media: { slots: [{ node: '20', field: 'image' }, { node: '21', field: 'image' }] },
    outputs: ['SaveVideo'],
  },
  {
    id: 'qwen3_tts_voice_design',
    kind: 'tts',
    name: 'plan3 · Qwen3 TTS 音色设计',
    description: '人物音色设计：给定台词与音色描述，生成设计好的语音样本（Qwen3-TTS VoiceDesign）',
    sourceFile: 'qwen3_tts_voice_design_ui.json',
    roles: {
      text: { node: '2', field: 'text' },
      voice_description: { node: '2', field: 'voice_description' },
      seed: { node: '2', field: 'seed' },
      filename_prefix: { node: '3', field: 'filename_prefix' },
    },
    outputs: ['SaveAudio'],
  },
  {
    // 与上面同一套节点编号，差别在模型加载器：本版用 QwenTTSModelsLoader 直接按 repo_id 拉
    // Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign，不依赖本地预放权重（原版 Qwen3TTSModelLoader 需要 model_name）
    id: 'qwen3_tts_voice_design_gguf',
    kind: 'tts',
    name: 'Qwen3 TTS 音色设计 (GGUF)',
    description: '人物音色设计：给定台词与音色描述，生成设计好的语音样本（Qwen3-TTS VoiceDesign，按 repo_id 拉模型）',
    sourceFile: 'qwen3_tts_voice_design_GGUF.json',
    roles: {
      text: { node: '74', field: 'value' },
      voice_description: { node: '75', field: 'value' },
      seed: { node: '77', field: 'seed' },
      filename_prefix: { node: '47', field: 'filename_prefix' },
    },
    outputs: ['SaveAudio'],
  },
  // —— 云端 RunningHub API 工作流（provider=runninghub 时固定使用，不随 hardware.mode 变化） ——
  {
    id: 'runninghub_krea2_t2i',
    kind: 't2i',
    name: 'Krea2 超写实文生图 (RunningHub)',
    description: '文生图（RunningHub 云端 Krea2 Turbo，超写实 8K）',
    sourceFile: 'RunningHub/Krea2 Trubo_api.json',
    roles: {
      positive_prompt: { node: '102', field: 'text' },
      width: { node: '100', field: 'width' },
      height: { node: '100', field: 'height' },
      seed: { node: '96', field: 'seed' },
      filename_prefix: { node: '95', field: 'filename_prefix' },
    },
    outputs: ['SaveImage'],
  },
  {
    id: 'runninghub_qwen_image_edit_2511_i2i',
    kind: 'i2i',
    name: 'Qwen-Image-Edit-2511 图生图 (RunningHub)',
    description: '图生图/图像编辑（RunningHub 云端 Qwen-Image-Edit-2511，参考图 + 编辑指令）',
    sourceFile: 'RunningHub/Qwen_Image_Edit_2511_api.json',
    roles: {
      positive_prompt: { node: '218', field: 'prompt' },
      negative_prompt: { node: '215', field: 'prompt' },
      image: { node: '41', field: 'image' },
      seed: { node: '212', field: 'seed' },
      filename_prefix: { node: '9', field: 'filename_prefix' },
    },
    outputs: ['SaveImage'],
  },
  {
    id: 'runninghub_minimax_h3_r2v',
    kind: 'r2v',
    name: 'MiniMax H3 Easy 视频 (RunningHub)',
    description: '参考图/参考音生成带语音的视频（RunningHub 云端 MiniMax H3 Easy）',
    sourceFile: 'RunningHub/MiniMax_H3_Easy_hybrid_api.json',
    roles: {
      positive_prompt: { node: '2', field: 'prompt' },
      seconds: { node: '2', field: 'seconds' },
      resolution: { node: '2', field: 'resolution' },
      aspect_ratio: { node: '2', field: 'aspect_ratio' },
      mode: { node: '2', field: 'mode', map: { text: 'image', first_last: 'image' } },
      width: { node: '2', field: 'width' },
      height: { node: '2', field: 'height' },
      seed: { node: '6', field: 'noise_seed' },
      filename_prefix: { node: '12', field: 'filename_prefix' },
    },
    media: {
      targetNode: '2',
      mediaField: 'media_',
      typeField: 'media_type_',
      loaders: { image: { class: 'LoadImage', field: 'image' }, audio: { class: 'LoadAudio', field: 'audio' }, video: { class: 'LoadVideo', field: 'file' } },
      reusePool: { image: ['40', '41', '42'], audio: ['43'], video: [] },
      maxImages: 9,
      maxAudioVideo: 3,
    },
    outputs: ['SaveVideo'],
  },
  {
    id: 'runninghub_qwen3_tts_voice_design',
    kind: 'tts',
    name: 'Qwen3 TTS 音色设计 (RunningHub)',
    description: '人物音色设计：给定台词与音色描述，生成设计好的语音样本（RunningHub 云端 Qwen3-TTS VoiceDesign）',
    sourceFile: 'RunningHub/qwen3_tts_voice_design_api.json',
    roles: {
      text: { node: '74', field: 'value' },
      voice_description: { node: '75', field: 'value' },
      seed: { node: '77', field: 'seed' },
      filename_prefix: { node: '47', field: 'filename_prefix' },
    },
    outputs: ['SaveAudio'],
  },
  // —— 背景音乐（MiniMax Music3）：本地 int8 量化版 + 云端 RunningHub fp16 两套 ——
  // 注意：本地这套是 int8 量化权重（audio_minimax_music_3.json 引用 minimax_music3_dit_int8_convrot），
  // 不是「英伟达原版模型」；fp16 权重只出现在云端工作流（workflows/RunningHub/…dit_fp16）。
  {
    id: 'minimax_music3',
    kind: 'music',
    name: 'MiniMax Music3 背景音乐',
    description: '背景音乐：给定音乐风格描述与歌词，生成一段带旋律的音乐（本地工作流，MiniMax Music3 DiT int8 量化版）',
    sourceFile: 'audio_minimax_music_3.json',
    roles: {
      // 节点号必须与 sourceFile 里真实存在的节点一致：setInput 找不到节点时只打一条 warn 就跳过，
      // 会把 caption/lyrics/max_duration/seed 全部丢掉 → 用模板里的占位描述与固定种子生成（音乐不符+每次都一样）。
      caption: { node: '37:13', field: 'caption' },
      lyrics: { node: '37:13', field: 'lyrics' },
      max_duration: { node: '37:13', field: 'max_duration' },
      seed: { node: '37:38', field: 'seed' },
      filename_prefix: { node: '35', field: 'filename_prefix' },
    },
    outputs: ['SaveAudioAdvanced'],
  },
  {
    id: 'runninghub_minimax_music3',
    kind: 'music',
    name: 'MiniMax Music3 背景音乐 (RunningHub)',
    description: '背景音乐：给定音乐风格描述与歌词，生成一段带旋律的音乐（RunningHub 云端 MiniMax Music3，DiT fp16）',
    sourceFile: 'RunningHub/audio_minimax_music_3.json',
    roles: {
      // 同本地版：节点号取自 RunningHub 版工作流（扁平编号 41–51）里的真实节点。
      caption: { node: '42', field: 'caption' },
      lyrics: { node: '42', field: 'lyrics' },
      max_duration: { node: '42', field: 'max_duration' },
      seed: { node: '49', field: 'seed' },
      filename_prefix: { node: '35', field: 'filename_prefix' },
    },
    outputs: ['SaveAudioAdvanced'],
  },
  // —— 音色克隆（Qwen3-TTS Voice Clone）：给定参考语音 + 说话内容，克隆参考音色朗读文本 ——
  {
    id: 'qwen3_tts_voice_clone',
    kind: 'tts_clone',
    name: 'Qwen3 TTS 音色克隆',
    description: '音色克隆：给定参考语音与说话内容，克隆参考音色朗读文本（Qwen3-TTS Voice Clone）',
    sourceFile: 'Qwen3-TTS_Voice_Clone_Reference.json',
    roles: {
      text: { node: '42', field: 'text' },
      ref_audio: { node: '6', field: 'audio' },
      seed: { node: '42', field: 'seed' },
      filename_prefix: { node: '8', field: 'filename_prefix' },
    },
    outputs: ['SaveAudio'],
  },
  {
    // 与上一条同一张图，差别只在参考音频不用转录：本机缺 Qwen3TTSSenseVoiceASR（参考音频转文本），
    // 剪掉它并把 x_vector_only 打开 —— 只学音色、不学参考的朗读细节，因此不需要 ref_text。
    id: 'qwen3_tts_voice_clone_noasr',
    kind: 'tts_clone',
    hw: 'amd',
    name: 'Qwen3 TTS 音色克隆 (本地·免转录)',
    description: '音色克隆：给定参考语音与说话内容，克隆参考音色朗读文本（本地版，不需要 SenseVoice 转录参考音频）',
    sourceFile: 'Qwen3-TTS_Voice_Clone_Reference.json',
    roles: {
      text: { node: '42', field: 'text' },
      ref_audio: { node: '6', field: 'audio' },
      ref_text: { node: '42', field: 'ref_text' },
      x_vector_only: { node: '42', field: 'x_vector_only' },
      seed: { node: '42', field: 'seed' },
      filename_prefix: { node: '8', field: 'filename_prefix' },
    },
    // 规格自带固定值：ref_text 是必填项，x_vector_only 模式下不参与建模，给空串即可
    fixed: { x_vector_only: true, ref_text: '' },
    prune: ['40'],
    outputs: ['SaveAudio'],
  },
  {
    id: 'runninghub_qwen3_tts_voice_clone',
    kind: 'tts_clone',
    name: 'Qwen3 TTS 音色克隆 (RunningHub)',
    description: '音色克隆：给定参考语音与说话内容，克隆参考音色朗读文本（RunningHub 云端 Qwen3-TTS Voice Clone）',
    sourceFile: 'RunningHub/Qwen3-TTS_Voice_Clone_Reference.json',
    roles: {
      text: { node: '45', field: '文本' },
      ref_audio: { node: '6', field: 'audio' },
      seed: { node: '45', field: 'seed' },
      filename_prefix: { node: '8', field: 'filename_prefix' },
    },
    outputs: ['SaveAudio'],
  },
  // —— MiniMax H3 Easy r2v 二次采样超分（>768P：1080P/2K/4K）——
  // 首遍按 768P 生成，再用 MiniMaxH3EasyLatentUpscaler3D 的 mode.scale 线性超分。
  // 节点号取自已读的两个超分工作流，本地与 RunningHub 版节点号一致。
  {
    id: 'minimax_h3_r2v_upscale',
    kind: 'r2v',
    name: 'MiniMax H3 Ref2VA 视频（二次采样超分）',
    description: '参考图/参考音生成带语音的视频（MiniMax H3 Easy + Sigma 二次采样 Latent 超分，1080P/2K/4K）',
    sourceFile: 'MiniMax_H3_Easy_hybrid_r2v_Sigma_Latent_Upscale.json',
    roles: {
      positive_prompt: { node: '256', field: 'prompt' },
      seconds: { node: '256', field: 'seconds' },
      resolution: { node: '256', field: 'resolution' },
      aspect_ratio: { node: '256', field: 'aspect_ratio' },
      mode: { node: '256', field: 'mode', map: { text: 'image', first_last: 'image' } },
      width: { node: '256', field: 'width' },
      height: { node: '256', field: 'height' },
      scale: { node: '210', field: 'mode.scale' },
      seed: { node: '129', field: 'noise_seed' },
      filename_prefix: { node: '272', field: 'filename_prefix' },
    },
    media: {
      targetNode: '256',
      mediaField: 'media_',
      typeField: 'media_type_',
      loaders: { image: { class: 'LoadImage', field: 'image' }, audio: { class: 'LoadAudio', field: 'audio' }, video: { class: 'LoadVideo', field: 'file' } },
      reusePool: { image: ['269', '270', '271'], audio: ['268'], video: [] },
      maxImages: 9,
      maxAudioVideo: 3,
    },
    outputs: ['SaveVideo'],
  },
  {
    id: 'runninghub_minimax_h3_r2v_upscale',
    kind: 'r2v',
    name: 'MiniMax H3 Easy 视频（二次采样超分）(RunningHub)',
    description: '参考图/参考音生成带语音的视频（RunningHub 云端 MiniMax H3 Easy + Sigma 二次采样 Latent 超分，1080P/2K/4K）',
    sourceFile: 'RunningHub/MiniMax_H3_Easy_hybrid_r2v_Sigma_Latent_Upscale_rh_api.json',
    roles: {
      positive_prompt: { node: '256', field: 'prompt' },
      seconds: { node: '256', field: 'seconds' },
      resolution: { node: '256', field: 'resolution' },
      aspect_ratio: { node: '256', field: 'aspect_ratio' },
      mode: { node: '256', field: 'mode', map: { text: 'image', first_last: 'image' } },
      width: { node: '256', field: 'width' },
      height: { node: '256', field: 'height' },
      scale: { node: '210', field: 'mode.scale' },
      seed: { node: '129', field: 'noise_seed' },
      filename_prefix: { node: '272', field: 'filename_prefix' },
    },
    media: {
      targetNode: '256',
      mediaField: 'media_',
      typeField: 'media_type_',
      loaders: { image: { class: 'LoadImage', field: 'image' }, audio: { class: 'LoadAudio', field: 'audio' }, video: { class: 'LoadVideo', field: 'file' } },
      reusePool: { image: ['269', '270', '271'], audio: ['268'], video: [] },
      maxImages: 9,
      maxAudioVideo: 3,
    },
    outputs: ['SaveVideo'],
  },
];

export function getDefaultSpecById(id) {
  return DEFAULT_SPECS.find((s) => s.id === id);
}

// 选择云端 RunningHub 时的配套 API 工作流映射：定义在 lib/shared/index.js（与前端共用同一份）。
// 云端 RunningHub 也允许通过 config.workflows 自定义覆盖，未配置时回落该映射。

// 每种任务（t2i/i2i/r2v/tts）用哪个规格：优先 config.json 的 workflows（loadConfig 已按 hardware.mode 解析），
// 其次按 hardware.mode 预设兜底，最后回到仓库原版（英伟达）默认。
const KIND_FALLBACK = HW_PRESETS.nvidia;

// 自定义工作流（DB 行）查找：支持按 spec.id / 行 id / name 匹配，返回可提交的完整 spec。
function findCustomSpec(id) {
  if (!id) return null;
  for (const w of Workflows.list()) {
    if (w.spec?.id === id || w.id === id || w.name === id) {
      return { ...w.spec, id: w.spec?.id || id, name: w.name, kind: w.kind, sourceFile: w.sourceFile };
    }
  }
  return null;
}

export function getSpecForKind(cfg, kind) {
  let id;
  if (cfg?.comfyui?.provider === 'runninghub') {
    id = cfg?.workflows?.[kind] || RUNNINGHUB_WORKFLOWS[kind];
  } else {
    id = cfg?.workflows?.[kind] || HW_PRESETS[hardwareMode(cfg)][kind] || KIND_FALLBACK[kind];
  }
  const spec = id ? (getDefaultSpecById(id) || findCustomSpec(id)) : null;
  if (!spec) throw new Error('未找到工作流规格：' + kind + ' → ' + id);
  return spec;
}

// AMD 的 hyperflow 把「参考生视频」拆成了四条同权重工作流，按模式与图片数挑其中一条：
// 文生 / 图生（首帧）/ 首尾帧 / 全能参考。其余模式（如数字人）仍走参考版，它接收图片+音频。
const R2V_GGUF_BY_MODE = {
  text: 'minimax_h3_t2v_gguf',
  image: 'minimax_h3_i2v_gguf',
  first_last: 'minimax_h3_flf2v_gguf',
  reference: 'minimax_h3_r2v_gguf',
};
function r2vGgufSpecId(mode, images) {
  const n = Math.max(0, Math.floor(Number(images) || 0));
  // 无任何媒体的分镜被 inferVideoMode 推断成 image，实际是文生；image 带 2 图才是首尾帧
  if (mode === 'text' || (mode === 'image' && n === 0)) return R2V_GGUF_BY_MODE.text;
  if (mode === 'image' || mode === 'first_last') return n >= 2 ? R2V_GGUF_BY_MODE.first_last : R2V_GGUF_BY_MODE.image;
  return R2V_GGUF_BY_MODE.reference;
}

// 分镜视频模式 → 工作流 kind（独立槽位）。与 r2vGgufSpecId 判定等价：image 模式按图片数细分。
function videoKindForMode(mode, images) {
  const n = Math.max(0, Math.floor(Number(images) || 0));
  if (mode === 'text' || (mode === 'image' && n === 0)) return 't2v';
  if (mode === 'image' || mode === 'first_last') return n >= 2 ? 'first_last' : 'i2v';
  if (mode === 'digital_human') return 'digital_human';
  return 'reference';
}

// r2v 按分辨率选规格：1080P/2K/4K 用二次采样超分工作流，其余（≤768P）走普通 r2v。
// AMD（GGUF 量化版）没有配套超分工作流，回落普通 r2v（分辨率仍按 megapixels 直写）。
// 返回 { spec, scale, resolution }：scale 非 null 时 resolution 为首遍基准分辨率（768P）。
export function getR2vSpecForResolution(cfg, resolution, mode = '', images = 0) {
  const scale = R2V_UPSCALE_SCALE[String(resolution || '')];
  if (scale && hardwareMode(cfg) !== 'amd') {
    const id = cfg?.comfyui?.provider === 'runninghub'
      ? 'runninghub_minimax_h3_r2v_upscale'
      : 'minimax_h3_r2v_upscale';
    return { spec: getDefaultSpecById(id), scale, resolution: R2V_UPSCALE_BASE_RESOLUTION };
  }
  // 增量：用户显式配置了该视频模式的独立槽位时优先使用；未配置则保持旧逻辑，结果与现状完全一致。
  const kind = videoKindForMode(mode, images);
  if (cfg?.workflows?.[kind]) {
    const s = getSpecForKind(cfg, kind);
    return { spec: s, scale: null, resolution: String(resolution || '') };
  }
  const spec = getSpecForKind(cfg, 'r2v');
  // 只有默认落在 AMD 参考版时才按模式分流；用户显式选了别的工作流就尊重选择
  if (spec.id === 'minimax_h3_r2v_gguf') {
    const byMode = getDefaultSpecById(r2vGgufSpecId(mode, images));
    if (byMode) return { spec: byMode, scale: null, resolution: String(resolution || '') };
  }
  return { spec, scale: null, resolution: String(resolution || '') };
}

// —— 技能工厂：确定性工作流解析 ——
// 识别节点类别与语义角色，产出一个「候选规格」。歧义处由上层（LLM 确认）修正。
const LOADER_CLASSES = {
  LoadImage: { mediaType: 'image', field: 'image' },
  LoadAudio: { mediaType: 'audio', field: 'audio' },
  LoadVideo: { mediaType: 'video', field: 'file' },
  UploadImage: { mediaType: 'image', field: 'image' },
};
const SAVE_CLASSES = ['SaveImage', 'SaveVideo', 'SaveAnimatedWEBP', 'VHS_VideoCombine'];
const SAMPLE_CLASSES = ['KSampler', 'SamplerCustomAdvanced', 'KSamplerAdvanced'];
const MODEL_LOADER_RE = /(UNET|CLIP|VAE|Checkpoint|Diffusion|Lora|ControlNet).*Loader|Loader.*(Model|CLIP|VAE|UNET)/i;

function isLoader(classType) { return !!LOADER_CLASSES[classType] || MODEL_LOADER_RE.test(classType); }
function isSave(classType) { return SAVE_CLASSES.includes(classType); }
function isSampler(classType) { return SAMPLE_CLASSES.includes(classType); }

// 判断一个输入值是否为节点引用（ComfyUI 的 ["id", slot]）
function isLink(v) { return Array.isArray(v) && typeof v[0] === 'string'; }

// 文本/提示词候选：字段名 text 或 prompt 且值为字符串
function textRoles(nodes) {
  const pos = []; const neg = [];
  for (const [id, n] of Object.entries(nodes)) {
    const inputs = n.inputs || {};
    for (const [field, val] of Object.entries(inputs)) {
      if (typeof val !== 'string') continue;
      if (field === 'text' || field === 'prompt') {
        const title = (n._meta?.title || n.class_type || '').toLowerCase();
        const isNeg = /neg|negative|负向|负面/.test(title + ' ' + field);
        const sample = val;
        if (isNeg) neg.push({ node: id, field, sample, title: n._meta?.title || n.class_type });
        else pos.push({ node: id, field, sample, title: n._meta?.title || n.class_type });
      }
    }
  }
  return { pos, neg };
}

export function analyzeWorkflow(json, { kindGuess = 'custom', name = '' } = {}) {
  const nodes = json || {};
  const entry = Object.entries(nodes);

  const loaders = { image: [], audio: [], video: [] };
  const modelLoaders = [];
  const saves = [];
  const samplers = [];
  const sizeNodes = [];

  for (const [id, n] of entry) {
    const ct = n.class_type || '';
    if (LOADER_CLASSES[ct]) loaders[LOADER_CLASSES[ct].mediaType].push({ node: id, class: ct, field: LOADER_CLASSES[ct].field });
    else if (MODEL_LOADER_RE.test(ct)) modelLoaders.push({ node: id, class: ct });
    if (isSave(ct)) saves.push({ node: id, class: ct, field: 'filename_prefix' });
    if (isSampler(ct)) samplers.push({ node: id, class: ct });
    // 尺寸：Empty*LatentImage 的 width/height
    const inputs = n.inputs || {};
    if ((ct.startsWith('Empty') && ct.includes('Latent')) || (inputs.width != null && inputs.height != null && ct.includes('Latent'))) {
      sizeNodes.push({ node: id, class: ct });
    }
  }

  const { pos, neg } = textRoles(nodes);

  // 猜语义角色
  const roles = {};
  if (pos.length) roles.positive_prompt = { node: pos[0].node, field: pos[0].field };
  if (neg.length) roles.negative_prompt = { node: neg[0].node, field: neg[0].field };
  if (sizeNodes.length) { roles.width = { node: sizeNodes[0].node, field: 'width' }; roles.height = { node: sizeNodes[0].node, field: 'height' }; }
  // seed：sampler 或 RandomNoise
  for (const [id, n] of entry) {
    const inputs = n.inputs || {};
    if (inputs.seed != null && (isSampler(n.class_type || '') || (n.class_type || '').includes('Noise'))) {
      roles.seed = { node: id, field: 'seed' };
      break;
    }
    if (inputs.noise_seed != null) { roles.seed = { node: id, field: 'noise_seed' }; break; }
  }
  if (saves.length) roles.filename_prefix = { node: saves[0].node, field: 'filename_prefix' };

  // 判断是否视频类（有时长/分辨率/宽高比字段）
  const hasVideoFields = entry.some(([, n]) => {
    const i = n.inputs || {};
    return i.seconds != null || i.resolution != null || i.aspect_ratio != null;
  });
  if (hasVideoFields) {
    for (const [id, n] of entry) {
      const i = n.inputs || {};
      if (i.seconds != null && !roles.seconds) roles.seconds = { node: id, field: 'seconds' };
      if (i.resolution != null && !roles.resolution) roles.resolution = { node: id, field: 'resolution' };
      if (i.aspect_ratio != null && !roles.aspect_ratio) roles.aspect_ratio = { node: id, field: 'aspect_ratio' };
    }
  }

  // 图生图：LoadImage 且非媒体数组 -> image 角色
  if (!roles.image && loaders.image.length) roles.image = { node: loaders.image[0].node, field: loaders.image[0].field };

  const kind = kindGuess === 'custom'
    ? (saves.some((s) => s.class === 'SaveVideo') || hasVideoFields ? 'r2v' : (loaders.image.length ? 'i2i' : 't2i'))
    : kindGuess;

  return {
    kind,
    name: name || '未命名工作流',
    description: '',
    sourceFile: '',
    roles,
    media: null,
    outputs: saves.map((s) => s.class),
    // 供 LLM 确认用的诊断信息
    diagnostics: {
      loaders, modelLoaders, saves, samplers, sizeNodes,
      textCandidates: { pos, neg },
      hasVideoFields,
    },
  };
}

export function listWorkflowFiles() {
  if (!fs.existsSync(WORKFLOWS_DIR)) return [];
  return fs.readdirSync(WORKFLOWS_DIR).filter((f) => f.endsWith('.json'));
}
