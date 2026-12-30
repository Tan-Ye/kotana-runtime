import { memo } from "react";

/**
 * 大肥鱼的矢量形象：一只小鲸鱼，向 DeepSeek 的蓝鲸致意。
 *
 * 只用纯色和少量圆角形状，靠呼吸、眨眼和摆尾三个动作让它看起来活着。
 * 颜色走 CSS 变量，跟随当前人格主题（DeepSeek 是它的官方蓝，其他模型用 Kotana 的墨绿），
 * 默认值就是 DeepSeek 蓝，脱离主题单独渲染时也不难看。
 */
export const WhaleAvatar = memo(function WhaleAvatar({
  className,
}: {
  className?: string;
}) {
  return (
    <svg
      className={className}
      viewBox="0 0 200 170"
      role="img"
      aria-label="Kotana"
    >
      {/* 整体放大一点，别让小鲸鱼缩在画布中间 */}
      <g transform="translate(100 96) scale(1.16) translate(-100 -96)">
        {/* 尾鳍：两片叶子挂在身体右侧，围绕连接点摆动 */}
        <g transform="translate(146 96)">
          <g className="kn-whale-tail">
            <path
              d="M0 0C10-6 20-18 23-33c9 9 11 24 2 33z"
              fill="var(--whale-tail, #3b53d9)"
            />
            <path
              d="M0 0C10 6 20 18 23 33c9-9 11-24 2-33z"
              fill="var(--whale-body, #4d6bfe)"
            />
          </g>
        </g>

        <g transform="rotate(-5 92 96)">
          {/* 身体 */}
          <ellipse
            cx="92"
            cy="96"
            rx="58"
            ry="42"
            fill="var(--whale-body, #4d6bfe)"
          />
          {/* 肚皮 */}
          <path
            d="M36 104c6 22 28 34 56 34s48-12 56-34c-16 11-34 17-56 17s-40-6-56-17z"
            fill="var(--whale-belly, #c3d0ff)"
          />
          {/* 胸鳍 */}
          <path
            d="M66 112c-1 13 7 23 17 26 1-11-5-21-17-26z"
            fill="var(--whale-fin, #3b53d9)"
          />
          {/* 眼睛 */}
          <g className="kn-whale-eye">
            <circle cx="64" cy="86" r="5.4" fill="#0B1020" />
            <circle cx="65.9" cy="84" r="1.7" fill="#ffffff" opacity=".9" />
          </g>
          {/* 腮红与微笑 */}
          <ellipse
            cx="53"
            cy="100"
            rx="7"
            ry="4"
            fill="var(--whale-blush, #8ea4ff)"
            opacity=".5"
          />
          <path
            d="M52 106c7 6 17 7 25 2"
            fill="none"
            stroke="var(--whale-smile, #eef2ff)"
            strokeWidth="3.4"
            strokeLinecap="round"
            opacity=".85"
          />
        </g>
      </g>
    </svg>
  );
});
