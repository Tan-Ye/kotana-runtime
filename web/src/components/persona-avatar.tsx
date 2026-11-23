import { useState } from "react";
import type { PersonaId } from "@/lib/persona";
import { WhaleAvatar } from "@/components/whale-avatar";

/**
 * 人格形象。
 *
 * 有授权立绘的模型直接上图片，没有的退回内置矢量鲸鱼——
 * 这样换模型时界面不会出现空白，也方便以后逐个补立绘。
 */
const PORTRAITS: Partial<Record<PersonaId, { src: string; srcSet: string; alt: string }>> = {
  deepseek: {
    src: "/personas/deepseek.png",
    srcSet: "/personas/deepseek-192.png 192w, /personas/deepseek.png 512w",
    alt: "大肥鱼（鲸鱼娘）",
  },
};

/** 按当前人格渲染形象：优先用立绘，加载失败就用矢量鲸鱼兜底。 */
export function PersonaAvatar({
  persona,
  className,
}: {
  persona: PersonaId;
  className?: string;
}) {
  const portrait = PORTRAITS[persona];
  const [failed, setFailed] = useState(false);

  if (!portrait || failed) {
    return <WhaleAvatar className={className} />;
  }

  return (
    <img
      className={className}
      src={portrait.src}
      srcSet={portrait.srcSet}
      sizes="196px"
      alt={portrait.alt}
      draggable={false}
      onError={() => setFailed(true)}
    />
  );
}
