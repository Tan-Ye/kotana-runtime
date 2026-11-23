import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** 合并条件类名并去掉 Tailwind 冲突项。 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
