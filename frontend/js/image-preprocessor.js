/**
 * 图片预处理模块 — Image Preprocessor
 *
 * 功能：将用户选择的图片经 Canvas 压缩/标准化后，输出统一的 Base64 字符串。
 * 完整链路：File → Image → Canvas(resize+jpeg) → Blob → Base64
 *
 * 设计目标（面向移动端 AI 食物识别场景）：
 *   - 最大尺寸 1024px（长边），保证 AI 可识别的同时控制体积
 *   - 输出 JPEG，质量 0.80，文件大小通常落在 80–300KB
 *   - 处理 EXIF 旋转问题（移动端拍照常见）
 *   - 完整的尺寸/体积日志，方便调试
 */

export const ImagePreprocessor = (() => {
  'use strict';

  // ======================== 默认配置 ========================

  const DEFAULTS = {
    /** 长边最大像素，超出等比缩放 */
    maxDimension: 1024,
    /** JPEG 输出质量 0–1 */
    quality: 0.80,
    /** 输出 MIME 类型 */
    outputFormat: 'image/jpeg',
    /** 超过此尺寸 (bytes) 才触发压缩，小图直接透传 */
    compressThreshold: 100 * 1024, // 100KB
  };

  // ======================== 工具函数 ========================

  /**
   * 加载 Image 元素
   * @param {string} src — URL 或 Base64
   * @returns {Promise<HTMLImageElement>}
   */
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();

      // 设置超时（30s，大图或网络慢时兜底）
      const timer = setTimeout(() => {
        img.src = '';
        reject(new Error('图片加载超时'));
      }, 30000);

      img.onload = () => {
        clearTimeout(timer);
        resolve(img);
      };

      img.onerror = () => {
        clearTimeout(timer);
        img.src = '';
        reject(new Error('图片加载失败，文件可能已损坏'));
      };

      // 修复移动端拍照 EXIF 旋转问题
      // https://developer.mozilla.org/en-US/docs/Web/CSS/image-orientation
      img.style.imageOrientation = 'from-image';
      img.src = src;
    });
  }

  /**
   * 计算缩放后的尺寸（保持宽高比，长边不超过 maxDimension）
   * @param {number} srcW 原始宽度
   * @param {number} srcH 原始高度
   * @param {number} maxDim 最大尺寸
   * @returns {{ width: number, height: number }}
   */
  function calcResizeDimensions(srcW, srcH, maxDim) {
    // 已小于限制，不放大
    if (srcW <= maxDim && srcH <= maxDim) {
      return { width: srcW, height: srcH };
    }

    const ratio = Math.min(maxDim / srcW, maxDim / srcH);
    return {
      width: Math.round(srcW * ratio),
      height: Math.round(srcH * ratio),
    };
  }

  /**
   * Canvas → Blob
   * @param {HTMLCanvasElement} canvas
   * @param {string} format — MIME type
   * @param {number} quality — 0–1
   * @returns {Promise<Blob>}
   */
  function canvasToBlob(canvas, format, quality) {
    // toBlob 有兼容问题：iOS Safari 某些版本支持不完整
    // 用 callback 包装成 Promise，同时提供 toDataURL fallback
    if (typeof canvas.toBlob === 'function') {
      return new Promise((resolve, reject) => {
        canvas.toBlob(
          (blob) => {
            if (blob) {
              resolve(blob);
            } else {
              reject(new Error('Canvas toBlob 返回空'));
            }
          },
          format,
          quality
        );
      });
    }

    // 兜底：通过 toDataURL → Blob 转换
    console.warn('[ImagePreprocessor] canvas.toBlob 不可用，使用 toDataURL 兜底');
    const dataUrl = canvas.toDataURL(format, quality);
    const blob = dataURLToBlob(dataUrl);
    if (!blob) {
      return Promise.reject(new Error('Canvas 导出失败'));
    }
    return Promise.resolve(blob);
  }

  /**
   * DataURL → Blob
   * @param {string} dataUrl
   * @returns {Blob|null}
   */
  function dataURLToBlob(dataUrl) {
    try {
      const parts = dataUrl.split(',');
      const mime = parts[0].match(/:(.*?);/)[1];
      const bytes = atob(parts[1]);
      const buffer = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) {
        buffer[i] = bytes.charCodeAt(i);
      }
      return new Blob([buffer], { type: mime });
    } catch (e) {
      console.error('[ImagePreprocessor] dataURLToBlob 失败:', e);
      return null;
    }
  }

  /**
   * Blob → Base64 DataURL
   * @param {Blob} blob
   * @returns {Promise<string>}
   */
  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Blob → Base64 读取失败'));
      reader.readAsDataURL(blob);
    });
  }

  /**
   * 格式化文件大小为人类可读字符串
   * @param {number} bytes
   * @returns {string}
   */
  function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
  }

  // ======================== 核心 API ========================

  /**
   * 预处理图片：从 File 到标准化 Base64
   *
   * 管道：File → loadImage → Canvas(resize) → toBlob(jpeg) → toBase64
   *
   * @param {File} file — 用户选择的图片文件
   * @param {Object} [options] — 可选配置
   * @param {number} [options.maxDimension=1024] — 长边最大像素
   * @param {number} [options.quality=0.80] — JPEG 质量 0–1
   * @param {string} [options.outputFormat='image/jpeg'] — 输出 MIME
   * @param {number} [options.compressThreshold=102400] — 低于此体积不压缩 (bytes)
   * @returns {Promise<{base64: string, width: number, height: number, blob: Blob, originalSize: number, compressedSize: number, wasCompressed: boolean}>}
   */
  async function preprocess(file, options = {}) {
    const config = { ...DEFAULTS, ...options };
    const originalSize = file.size;

    // ---- 1. 校验输入 ----
    if (!file || !(file instanceof File)) {
      throw new Error('参数错误：需要 File 对象');
    }
    if (!file.type.startsWith('image/')) {
      throw new Error('文件不是图片格式：' + file.type);
    }

    // ---- 2. 读取原始文件为 Base64（用作预览 + 可能的透传） ----
    const originalBase64 = await blobToBase64(file);

    // ---- 3. 加载为 Image ----
    console.log(
      `[ImagePreprocessor] 开始处理: ${file.name}, 原始大小 ${formatSize(originalSize)}, ` +
      `类型 ${file.type}`
    );

    const img = await loadImage(originalBase64);
    const srcW = img.naturalWidth;
    const srcH = img.naturalHeight;

    // ---- 4. 判断是否需要压缩 ----
    const needsResize = srcW > config.maxDimension || srcH > config.maxDimension;
    const needsCompress = originalSize > config.compressThreshold;

    if (!needsResize && !needsCompress) {
      // 小图直接透传原始数据，避免 Canvas 重编码损失
      console.log(
        `[ImagePreprocessor] 无需压缩: ${srcW}x${srcH}, ` +
        `${formatSize(originalSize)} < 阈值 ${formatSize(config.compressThreshold)}`
      );
      return {
        base64: originalBase64,
        width: srcW,
        height: srcH,
        blob: file, // 保留原始 Blob
        originalSize: originalSize,
        compressedSize: originalSize,
        wasCompressed: false,
      };
    }

    // ---- 5. Canvas 缩放 ----
    const { width, height } = calcResizeDimensions(srcW, srcH, config.maxDimension);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    // 使用双线性插值（默认），速度与质量平衡
    // 如需更高画质可启用 imageSmoothingQuality
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium'; // 'low' | 'medium' | 'high'
    ctx.drawImage(img, 0, 0, width, height);

    // ---- 6. Canvas → Blob（JPEG 压缩） ----
    const blob = await canvasToBlob(canvas, config.outputFormat, config.quality);
    const compressedSize = blob.size;

    // ---- 7. Blob → Base64 ----
    const base64 = await blobToBase64(blob);

    // ---- 8. 日志 & 返回 ----
    const ratio = ((1 - compressedSize / originalSize) * 100).toFixed(1);
    console.log(
      `[ImagePreprocessor] 完成: ${srcW}x${srcH} → ${width}x${height}, ` +
      `${formatSize(originalSize)} → ${formatSize(compressedSize)} (${ratio}%), ` +
      `quality=${config.quality}, format=${config.outputFormat}`
    );

    return {
      base64: base64,
      width: width,
      height: height,
      blob: blob,
      originalSize: originalSize,
      compressedSize: compressedSize,
      wasCompressed: true,
    };
  }

  /**
   * 批量预处理（多个文件）
   * @param {File[]} files
   * @param {Object} [options]
   * @returns {Promise<Array>}
   */
  async function preprocessAll(files, options = {}) {
    const results = await Promise.allSettled(
      files.map((file) => preprocess(file, options))
    );

    return results.map((r, i) => {
      if (r.status === 'fulfilled') {
        return r.value;
      }
      console.error(
        `[ImagePreprocessor] 文件 #${i + 1} 处理失败:`,
        r.reason?.message || r.reason
      );
      return { error: r.reason?.message || '未知错误', file: files[i] };
    });
  }

  /**
   * 仅获取压缩后的 Blob（不上传时使用）
   * @param {File} file
   * @param {Object} [options]
   * @returns {Promise<Blob>}
   */
  async function preprocessToBlob(file, options = {}) {
    const result = await preprocess(file, options);
    return result.blob;
  }

  // ======================== 导出 ========================

  return {
    preprocess,        // 主入口：File → { base64, ... }
    preprocessAll,     // 批量处理
    preprocessToBlob,  // 仅输出 Blob
    DEFAULTS,          // 默认配置（可外部覆盖）
    // 辅助（调试用）
    formatSize,
    calcResizeDimensions,
    loadImage,
    canvasToBlob,
    blobToBase64,
    dataURLToBlob,
  };
})();
